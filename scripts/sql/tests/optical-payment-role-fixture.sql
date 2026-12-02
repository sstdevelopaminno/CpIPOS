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
-- Real shared transaction body copied from live catalog, never changed in this candidate.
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
$function$
;
revoke all on function app.complete_pos_payment_tx(uuid,uuid,uuid,uuid,jsonb,text) from public,anon,authenticated;
