-- Disposable PostgreSQL only; never connect to a real project.
-- Synthetic fixture from PR #655, exact function definitions recaptured 2026-12-03.
-- Isolated synthetic schema. No production data, URLs or credentials.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator nologin noinherit;
grant anon,authenticated,service_role to authenticator;
create schema app;
create type public.payment_method as enum ('cash','bank_transfer');
create function public.fixture_id(n int) returns uuid language sql immutable as $$select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create table public.users_profiles(id uuid primary key,is_active boolean not null,archived_at timestamptz);
create table public.branches(id uuid primary key,tenant_id uuid not null,is_active boolean not null);
create table public.user_branch_roles(user_id uuid,tenant_id uuid,branch_id uuid,role text);
create table public.subscription_packages(id uuid primary key,code text);
create table public.tenant_subscription_contracts(tenant_id uuid,package_id uuid,status text,ended_at timestamptz,metadata jsonb);
create table public.orders(id uuid primary key,tenant_id uuid,branch_id uuid,status text,subtotal numeric,total_amount numeric,grand_total numeric,discount_amount numeric default 0,gp_amount numeric default 0,tax_total numeric default 0,order_type text default 'takeaway',channel text default 'walk_home',paid_total numeric default 0,payment_completed_at timestamptz,payment_completed_by uuid);
create table public.order_items(order_id uuid,tenant_id uuid,branch_id uuid,product_id uuid,quantity numeric,line_total numeric);
create table public.products(id uuid primary key,tenant_id uuid,branch_id uuid,stock_deduction_mode text,metadata jsonb,is_active boolean,deleted_at timestamptz);
create table public.recipes(tenant_id uuid,branch_id uuid,product_id uuid);
create table public.optical_stock_bins(id uuid primary key,tenant_id uuid,branch_id uuid,product_id uuid,on_hand int,reserved int,updated_at timestamptz);
create table public.payments(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid,method public.payment_method,amount numeric,reference_no text,received_by uuid,request_group_id text);
create unique index idx_payments_tenant_branch_order_request_group on public.payments(tenant_id,branch_id,order_id,request_group_id) where request_group_id is not null;
create table public.optical_pos_sale_stock_ledger(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid,product_id uuid,stock_bin_id uuid,paid_request_group_id text,quantity int check(quantity>0),before_on_hand int check(before_on_hand>=0),after_on_hand int check(after_on_hand>=0),actor_user_id uuid,unique(tenant_id,branch_id,order_id,product_id));
create table public.audit_logs(tenant_id uuid,branch_id uuid,actor_user_id uuid,actor_role text,action text,target_table text,target_id uuid,metadata jsonb);
create table public.stock_movements(tenant_id uuid,branch_id uuid,movement_type text,ref_table text,ref_id uuid);
-- QR is intentionally outside the Optical fixture. Any accidental recipe path fails.
create function public.deduct_order_recipe_stock(uuid,uuid,uuid,text,uuid,text,text) returns setof integer language plpgsql as $$begin raise exception 'UNEXPECTED_RECIPE_DEDUCTION';end;$$;
insert into public.users_profiles values(public.fixture_id(1),true,null),(public.fixture_id(2),true,null);
insert into public.branches values(public.fixture_id(11),public.fixture_id(10),true),(public.fixture_id(21),public.fixture_id(20),true);
insert into public.user_branch_roles values(public.fixture_id(1),public.fixture_id(10),public.fixture_id(11),'staff'),(public.fixture_id(2),public.fixture_id(20),public.fixture_id(21),'owner');
insert into public.subscription_packages values(public.fixture_id(100),'custom'),(public.fixture_id(101),'business');
insert into public.tenant_subscription_contracts values(public.fixture_id(10),public.fixture_id(100),'active',null,'{"sales_modes":{"optical_retail":true},"pos_currency_code":"LAK"}'),(public.fixture_id(20),public.fixture_id(101),'active',null,'{}');
insert into public.products values(public.fixture_id(30),public.fixture_id(10),public.fixture_id(11),'unit_only','{"business_mode":"optical_retail","currency_code":"LAK"}',true,null);
insert into public.optical_stock_bins values(public.fixture_id(40),public.fixture_id(10),public.fixture_id(11),public.fixture_id(30),10,0,now());
insert into public.orders(id,tenant_id,branch_id,status,subtotal,total_amount,grand_total) select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),'queued',100,100,100 from generate_series(50,53)n;
insert into public.order_items select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),public.fixture_id(30),1,100 from generate_series(50,53)n;

-- MD5 97d294cd48f4fd3c8038a9542f34619e
CREATE OR REPLACE FUNCTION app.complete_pos_payment_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_received_by uuid, p_payment_lines jsonb, p_request_group_id text DEFAULT NULL::text)
 RETURNS TABLE(payment_group_id text, total_paid numeric, order_status text, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_subtotal numeric(12,2);
  v_total_amount numeric(12,2);
  v_grand_total numeric(12,2);
  v_discount_amount numeric(12,2);
  v_gp_amount numeric(12,2);
  v_tax_total numeric(12,2);
  v_item_subtotal numeric(12,2);
  v_expected_grand_total numeric(12,2);
  v_total_due numeric(12,2);
  v_total_paid numeric(12,2) := 0;
  v_line jsonb;
  v_method public.payment_method;
  v_amount numeric(12,2);
  v_reference text;
  v_order_type text;
  v_channel text;
  v_order_status text;
  v_existing_count integer := 0;
  v_existing_group_id text;
begin
  if p_payment_lines is null
     or jsonb_typeof(p_payment_lines) <> 'array'
     or jsonb_array_length(p_payment_lines) = 0 then
    raise exception 'PAYMENT_LINES_REQUIRED';
  end if;

  select
    round(coalesce(o.subtotal, 0), 2),
    round(coalesce(o.total_amount, 0), 2),
    case when o.grand_total is null then null else round(o.grand_total, 2) end,
    round(coalesce(o.discount_amount, 0), 2),
    round(coalesce(o.gp_amount, 0), 2),
    round(coalesce(o.tax_total, 0), 2),
    o.order_type::text,
    o.channel::text,
    o.status::text
  into
    v_subtotal,
    v_total_amount,
    v_grand_total,
    v_discount_amount,
    v_gp_amount,
    v_tax_total,
    v_order_type,
    v_channel,
    v_order_status
  from public.orders o
  where o.id = p_order_id
    and o.tenant_id = p_tenant_id
    and o.branch_id = p_branch_id
  for update;

  if not found then
    raise exception 'ORDER_NOT_FOUND';
  end if;

  select round(coalesce(sum(oi.line_total) filter (where coalesce(oi.quantity, 0) > 0), 0), 2)
    into v_item_subtotal
  from public.order_items oi
  where oi.tenant_id = p_tenant_id
    and oi.branch_id = p_branch_id
    and oi.order_id = p_order_id;

  if abs(v_item_subtotal - v_subtotal) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:ITEM_SUBTOTAL_MISMATCH';
  end if;

  if v_grand_total is not null and abs(v_total_amount - v_grand_total) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:TOTAL_GRAND_MISMATCH';
  end if;

  v_expected_grand_total := round(v_subtotal - v_discount_amount - v_gp_amount + v_tax_total, 2);
  if v_grand_total is not null and abs(v_grand_total - v_expected_grand_total) > 0.01 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:GRAND_FORMULA_MISMATCH';
  end if;

  v_total_due := coalesce(v_grand_total, v_total_amount);
  if v_total_due < 0 then
    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:NEGATIVE_TOTAL_DUE';
  end if;

  -- Global idempotency recovery: a fully-paid order may have stale non-completed
  -- order state after an interrupted/legacy flow. Never try to insert another
  -- payment in that case. Reconcile the order to completed and return replay.
  select
    coalesce(sum(p.amount), 0)::numeric(12,2),
    min(nullif(p.request_group_id, ''))
  into v_total_paid, v_existing_group_id
  from public.payments p
  where p.tenant_id = p_tenant_id
    and p.branch_id = p_branch_id
    and p.order_id = p_order_id;

  if v_total_paid > 0 then
    if abs(v_total_paid - v_total_due) <= 0.01 then
      update public.orders o
      set status = 'completed',
          paid_total = v_total_paid,
          payment_completed_at = coalesce(o.payment_completed_at, now()),
          payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
      where o.id = p_order_id
        and o.tenant_id = p_tenant_id
        and o.branch_id = p_branch_id
        and o.status <> 'cancelled';

      if not found then
        raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
      end if;

      return query
      select coalesce(v_existing_group_id, p_request_group_id, p_order_id::text), v_total_paid, 'completed'::text, true;
      return;
    end if;

    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:EXISTING_PAYMENT_TOTAL_MISMATCH';
  end if;

  if p_request_group_id is not null then
    select count(*)
      into v_existing_count
    from public.payments p
    where p.tenant_id = p_tenant_id
      and p.branch_id = p_branch_id
      and p.order_id = p_order_id
      and p.request_group_id = p_request_group_id;

    if v_existing_count > 0 then
      select coalesce(sum(p.amount), 0)::numeric(12,2)
        into v_total_paid
      from public.payments p
      where p.tenant_id = p_tenant_id
        and p.branch_id = p_branch_id
        and p.order_id = p_order_id
        and p.request_group_id = p_request_group_id;

      if abs(v_total_paid - v_total_due) <= 0.01 then
        update public.orders o
        set paid_total = v_total_paid,
            payment_completed_at = coalesce(o.payment_completed_at, now()),
            payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
        where o.id = p_order_id
          and o.tenant_id = p_tenant_id
          and o.branch_id = p_branch_id
          and o.status = 'completed';
      else
        raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:DUPLICATE_PAYMENT_TOTAL_MISMATCH';
      end if;

      return query
      select p_request_group_id, v_total_paid, 'completed'::text, true;
      return;
    end if;
  end if;

  if lower(coalesce(v_order_status, '')) in ('completed', 'paid', 'closed', 'cleared') then
    select
      coalesce(sum(p.amount), 0)::numeric(12,2),
      min(nullif(p.request_group_id, ''))
    into v_total_paid, v_existing_group_id
    from public.payments p
    where p.tenant_id = p_tenant_id
      and p.branch_id = p_branch_id
      and p.order_id = p_order_id;

    if abs(v_total_paid - v_total_due) <= 0.01 and v_total_paid > 0 then
      update public.orders o
      set paid_total = v_total_paid,
          payment_completed_at = coalesce(o.payment_completed_at, now()),
          payment_completed_by = coalesce(o.payment_completed_by, p_received_by)
      where o.id = p_order_id
        and o.tenant_id = p_tenant_id
        and o.branch_id = p_branch_id;

      return query
      select coalesce(v_existing_group_id, p_request_group_id, p_order_id::text), v_total_paid, 'completed'::text, true;
      return;
    end if;

    raise exception 'ORDER_FINANCIAL_INVARIANT_VIOLATION:COMPLETED_PAYMENT_TOTAL_MISMATCH';
  end if;

  if lower(coalesce(v_order_status, '')) = 'cancelled' then
    raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
  end if;

  v_total_paid := 0;
  for v_line in select value from jsonb_array_elements(p_payment_lines)
  loop
    v_method := (v_line->>'method')::public.payment_method;
    v_amount := round(coalesce((v_line->>'amount')::numeric, 0), 2);
    if v_amount <= 0 then
      raise exception 'INVALID_PAYMENT_AMOUNT';
    end if;
    v_total_paid := v_total_paid + v_amount;
  end loop;

  if abs(v_total_paid - v_total_due) > 0.01 then
    raise exception 'PAYMENT_TOTAL_MISMATCH';
  end if;

  if lower(coalesce(v_channel, '')) = 'table_qr'
     and not exists (
       select 1
       from public.stock_movements sm
       where sm.tenant_id = p_tenant_id
         and sm.branch_id = p_branch_id
         and sm.movement_type = 'sale_deduction'
         and sm.ref_table = 'orders'
         and sm.ref_id = p_order_id
     ) then
    perform *
    from public.deduct_order_recipe_stock(
      p_tenant_id,
      p_branch_id,
      p_order_id,
      v_order_type,
      p_received_by,
      'Auto deduction from Table QR payment',
      'table_qr_payment:' || p_order_id::text
    );
  end if;

  for v_line in select value from jsonb_array_elements(p_payment_lines)
  loop
    v_method := (v_line->>'method')::public.payment_method;
    v_amount := round(coalesce((v_line->>'amount')::numeric, 0), 2);
    v_reference := nullif(v_line->>'reference_no', '');

    insert into public.payments (
      tenant_id,
      branch_id,
      order_id,
      method,
      amount,
      reference_no,
      received_by,
      request_group_id
    ) values (
      p_tenant_id,
      p_branch_id,
      p_order_id,
      v_method,
      v_amount,
      v_reference,
      p_received_by,
      p_request_group_id
    );
  end loop;

  update public.orders o
  set status = 'completed',
      paid_total = v_total_paid,
      payment_completed_at = now(),
      payment_completed_by = p_received_by
  where o.id = p_order_id
    and o.tenant_id = p_tenant_id
    and o.branch_id = p_branch_id
    and o.status <> 'cancelled';

  if not found then
    raise exception 'ORDER_CANCELLED_OR_NOT_FOUND';
  end if;

  return query
  select coalesce(p_request_group_id, ''), v_total_paid, 'completed'::text, false;
end;
$function$;

-- MD5 7b2d2200d9cd95ad2a7ba97079a5babd
CREATE OR REPLACE FUNCTION public.optical_complete_pos_payment_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_received_by uuid, p_payment_lines jsonb, p_request_group_id text DEFAULT NULL::text)
 RETURNS TABLE(payment_group_id text, total_paid numeric, order_status text, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
declare
 v_order public.orders%rowtype;
 v_role text;
 v_valid integer;
 v_items integer;
 v_ledger integer;
 v_item record;
 v_bin public.optical_stock_bins%rowtype;
 v_payment record;
 v_request text;
begin
 -- Require POS backend service-role identity. End users must call authenticated API.
 if current_setting('request.jwt.claim.role',true) is distinct from 'service_role'
 then raise exception 'OPTICAL_PAYMENT_SERVICE_ROLE_REQUIRED';end if;
 if p_tenant_id is null or p_branch_id is null or p_order_id is null or p_received_by is null
   or p_request_group_id is null or length(btrim(p_request_group_id))<8
 then raise exception 'OPTICAL_PAYMENT_SCOPE_REQUIRED';end if;
 v_request:=btrim(p_request_group_id);
 select r.role::text into v_role from public.user_branch_roles r
 join public.users_profiles u on u.id=r.user_id
 join public.branches b on b.id=r.branch_id and b.tenant_id=r.tenant_id
 where r.user_id=p_received_by and r.tenant_id=p_tenant_id
   and r.branch_id=p_branch_id and u.is_active and u.archived_at is null
   and b.is_active and r.role::text in ('owner','manager','staff')
 limit 1;
 if v_role is null then raise exception 'OPTICAL_PAYMENT_CASHIER_FORBIDDEN';end if;
 select count(*) into v_valid from public.tenant_subscription_contracts c
 join public.subscription_packages pkg on pkg.id=c.package_id
 where c.tenant_id=p_tenant_id and c.status in ('active','trial')
   and (c.ended_at is null or c.ended_at>now());
 if v_valid<>1 then raise exception 'OPTICAL_PAYMENT_CONTRACT_AMBIGUOUS';end if;
 if not exists(select 1 from public.tenant_subscription_contracts c
   join public.subscription_packages pkg on pkg.id=c.package_id
   where c.tenant_id=p_tenant_id and c.status in ('active','trial')
   and (c.ended_at is null or c.ended_at>now()) and lower(pkg.code)='custom'
   and c.metadata->'sales_modes'->>'optical_retail'='true'
   and c.metadata->>'pos_currency_code'='LAK')
 then raise exception 'OPTICAL_PAYMENT_CONTRACT_NOT_LAK';end if;
 select * into v_order from public.orders o
 where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id
 for update;
 if not found or v_order.status='cancelled' then raise exception 'OPTICAL_PAYMENT_ORDER_INVALID';end if;
 select count(*) into v_items from (
   select oi.product_id from public.order_items oi
   where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
   group by oi.product_id
 ) i;
 if v_items<1 then raise exception 'OPTICAL_PAYMENT_NO_ITEMS';end if;
 select count(*) into v_ledger from public.optical_pos_sale_stock_ledger l
 where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id and l.order_id=p_order_id;
 if v_ledger>0 and v_ledger<>v_items then raise exception 'OPTICAL_PAYMENT_LEDGER_PARTIAL';end if;
 -- No off-ledger pre-existing completed payment may masquerade as a safe replay.
 if v_ledger=0 and exists(select 1 from public.payments p
    where p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.order_id=p_order_id)
 then raise exception 'OPTICAL_PAYMENT_HISTORICAL_RECONCILIATION_REQUIRED';end if;
 -- Validate all products and quantities. No fractional stock or recipe components.
 for v_item in
  select oi.product_id,sum(oi.quantity)::integer as qty
  from public.order_items oi
  where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
  group by oi.product_id order by oi.product_id
 loop
  if v_item.qty<1 or exists(select 1 from public.order_items oi where
    oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
    and oi.product_id=v_item.product_id and oi.quantity<>trunc(oi.quantity))
  then raise exception 'OPTICAL_PAYMENT_INVALID_ITEM_QUANTITY';end if;
  if not exists(select 1 from public.products p where p.id=v_item.product_id
     and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id
     and p.stock_deduction_mode='unit_only'
     and p.metadata->>'business_mode'='optical_retail'
     and p.metadata->>'currency_code'='LAK' and p.is_active and p.deleted_at is null)
  then raise exception 'OPTICAL_PAYMENT_INVALID_PRODUCT_SCOPE';end if;
  if exists(select 1 from public.recipes r where r.tenant_id=p_tenant_id
    and r.branch_id=p_branch_id and r.product_id=v_item.product_id)
  then raise exception 'OPTICAL_PAYMENT_LEGACY_RECIPE_NOT_ALLOWED';end if;
  select * into v_bin from public.optical_stock_bins b
    where b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
      and b.product_id=v_item.product_id for update;
  if not found then raise exception 'OPTICAL_PAYMENT_STOCK_NOT_RECEIVED';end if;
  if v_ledger=0 and v_bin.on_hand-v_bin.reserved<v_item.qty
  then raise exception 'OPTICAL_PAYMENT_INSUFFICIENT_AVAILABLE_STOCK';end if;
  if v_ledger>0 and not exists(select 1 from public.optical_pos_sale_stock_ledger l
   where l.tenant_id=p_tenant_id and l.branch_id=p_branch_id
   and l.order_id=p_order_id and l.product_id=v_item.product_id
   and l.stock_bin_id=v_bin.id and l.quantity=v_item.qty)
  then raise exception 'OPTICAL_PAYMENT_LEDGER_REPLAY_MISMATCH';end if;
 end loop;
 select * into v_payment from app.complete_pos_payment_tx(
   p_tenant_id,p_branch_id,p_order_id,p_received_by,p_payment_lines,v_request);
 if not found then raise exception 'OPTICAL_PAYMENT_RESULT_EMPTY';end if;
 if v_ledger>0 then
   if v_payment.duplicate_request is distinct from true then
     raise exception 'OPTICAL_PAYMENT_LEDGER_EXISTS_WITH_NEW_PAYMENT';end if;
   return query select v_payment.payment_group_id,v_payment.total_paid,
     v_payment.order_status,true;return;
 end if;
 if v_payment.duplicate_request is true then
   raise exception 'OPTICAL_PAYMENT_REPLAY_WITHOUT_STOCK_LEDGER';end if;
 for v_item in
  select oi.product_id,sum(oi.quantity)::integer as qty
  from public.order_items oi where oi.tenant_id=p_tenant_id
  and oi.branch_id=p_branch_id and oi.order_id=p_order_id
  group by oi.product_id order by oi.product_id
 loop
  select * into v_bin from public.optical_stock_bins b
   where b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
     and b.product_id=v_item.product_id for update;
  update public.optical_stock_bins b set on_hand=b.on_hand-v_item.qty,updated_at=now()
   where b.id=v_bin.id and b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
     and b.on_hand-b.reserved>=v_item.qty;
  if not found then raise exception 'OPTICAL_PAYMENT_STOCK_CONCURRENT_CHANGE';end if;
  insert into public.optical_pos_sale_stock_ledger(
    tenant_id,branch_id,order_id,product_id,stock_bin_id,paid_request_group_id,
    quantity,before_on_hand,after_on_hand,actor_user_id
  )values(p_tenant_id,p_branch_id,p_order_id,v_item.product_id,v_bin.id,
     v_payment.payment_group_id,v_item.qty,v_bin.on_hand,v_bin.on_hand-v_item.qty,p_received_by);
 end loop;
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,
   action,target_table,target_id,metadata)
 values(p_tenant_id,p_branch_id,p_received_by,v_role,'optical_pos_sale_stock_deducted',
   'orders',p_order_id,jsonb_build_object(
   'request_group_id',v_request,'payment_total_lak',v_payment.total_paid,
   'item_count',v_items));
 return query select v_payment.payment_group_id,v_payment.total_paid,
   v_payment.order_status,false;
end;
$function$;

-- MD5 c76631d0666fd167df493e677e07158e
CREATE OR REPLACE FUNCTION public.optical_open_with_deposit_due_v1(p_tenant_id uuid, p_branch_id uuid, p_actor uuid, p_shift_id uuid, p_customer_id uuid, p_seller_id uuid, p_items jsonb, p_discount_lak numeric, p_order_request_id uuid, p_payment_request_id uuid, p_amount_lak numeric, p_method text, p_transfer_reference text, p_verified_by uuid, p_due_date date)
 RETURNS TABLE(work_order_id uuid, payment_id uuid, paid_total numeric, remaining_amount numeric, duplicate_request boolean)
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare v record;v_due timestamptz;v_original_due timestamptz;
begin
 if current_setting('request.jwt.claim.role',true) is distinct from 'service_role'
 then raise exception 'OPTICAL_DEPOSIT_SERVICE_ROLE_REQUIRED' using errcode='42501';end if;
 if p_due_date is null or p_due_date<(now() at time zone 'Asia/Bangkok')::date
    or p_due_date>(now() at time zone 'Asia/Bangkok')::date+1825
 then raise exception 'OPTICAL_DUE_DATE_INVALID' using errcode='22023';end if;
 v_due:=(p_due_date::timestamp + interval '12 hours') at time zone 'Asia/Bangkok';
 -- The existing atomic financial transaction and its stock/idempotency locks
 -- are the single source of truth; failure to persist due date rolls back all.
 select * into strict v from public.optical_open_with_deposit_tx(
  p_tenant_id,p_branch_id,p_actor,p_shift_id,p_customer_id,p_seller_id,p_items,
  p_discount_lak,p_order_request_id,p_payment_request_id,p_amount_lak,p_method,
  p_transfer_reference,p_verified_by
 );
 select w.due_at into v_original_due from public.optical_work_orders w
 where w.id=v.work_order_id and w.tenant_id=p_tenant_id and w.branch_id=p_branch_id for update;
 if v.duplicate_request then
   if v_original_due is distinct from v_due then
      raise exception 'OPTICAL_DUE_DATE_IDEMPOTENCY_CONFLICT' using errcode='22023';
   end if;
 else
   update public.optical_work_orders w set due_at=v_due,updated_at=now()
   where w.id=v.work_order_id and w.tenant_id=p_tenant_id and w.branch_id=p_branch_id;
   if not found then raise exception 'OPTICAL_DUE_DATE_ORDER_NOT_FOUND';end if;
 end if;
 return query select v.work_order_id::uuid,v.payment_id::uuid,
   v.paid_total::numeric,v.remaining_amount::numeric,v.duplicate_request::boolean;
end;$function$;
revoke all on function app.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function app.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) to service_role;
revoke all on function public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.optical_complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) to service_role;
revoke all on function public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date) from public,anon,authenticated;
grant execute on function public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date) to service_role;
