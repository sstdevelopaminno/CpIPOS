-- Extend existing integrated synthetic fixture with actual booking/deposit dependencies.
alter table public.products add column sku text default 'TEST-FRAME',add column name text default 'Synthetic frame',add column price numeric default 100;
alter table public.optical_stock_bins add column unit_price numeric default 100,add column currency_code text default 'LAK';
alter table public.optical_work_orders alter column id set default gen_random_uuid(),add column customer_id uuid,add column eye_exam_id uuid,add column seller_id uuid,add column request_id uuid,add column request_payload_hash text,add column subtotal numeric,add column discount_amount numeric,add column paid_total numeric default 0,add column due_at timestamptz,add column note text,add column updated_at timestamptz default now();
alter table public.optical_payment_ledger alter column id set default gen_random_uuid(),alter column received_at set default now(),add column request_id uuid,add column received_by uuid;
create unique index optical_test_work_request on public.optical_work_orders(tenant_id,branch_id,request_id);
create unique index optical_test_payment_request on public.optical_payment_ledger(tenant_id,branch_id,request_id);
create table public.optical_customers(id uuid primary key,tenant_id uuid,branch_id uuid,deleted_at timestamptz);
create table public.optical_eye_exams(id uuid primary key,tenant_id uuid,branch_id uuid,customer_id uuid);
create table public.optical_work_order_lines(tenant_id uuid,branch_id uuid,work_order_id uuid,stock_bin_id uuid,product_id uuid,sku_snapshot text,description_snapshot text,quantity int,unit_price numeric);
create table public.optical_stock_reservations(tenant_id uuid,branch_id uuid,work_order_id uuid,stock_bin_id uuid,quantity int);
create table public.optical_work_order_events(tenant_id uuid,branch_id uuid,work_order_id uuid,request_id uuid,previous_status text,next_status text,actor_id uuid);
insert into public.optical_customers values(public.fixture_id(230),public.fixture_id(10),public.fixture_id(11),null);
update public.tenant_subscription_contracts set metadata=metadata||'{"custom_features":{"optical_work_orders":true,"optical_deposit":true}}' where tenant_id=public.fixture_id(10);
insert into public.shifts(id,tenant_id,branch_id,status,opened_by,metadata,opened_at,opening_cash)
 select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),'open',public.fixture_id(1),'{"business_shift_mode":"optical_daily","optical_country":"LA","optical_currency":"LAK","optical_timezone":"Asia/Vientiane"}',(date_trunc('day',now() at time zone 'Asia/Vientiane') at time zone 'Asia/Vientiane'),10 from unnest(array[231,232])n;
grant select,insert,update on public.optical_work_orders,public.optical_payment_ledger,public.optical_work_order_lines,public.optical_stock_reservations,public.optical_work_order_events to service_role;
grant select on public.optical_customers,public.optical_eye_exams to service_role;
-- Live service_role has SELECT and UPDATE on this table; the INVOKER
-- booking RPC needs both for SELECT FOR UPDATE and reservation increment.
grant select,update on public.optical_stock_bins to service_role;
-- Exact live inner transaction definitions, not mocked. Document numbering and production constraints are not reproduced.
CREATE OR REPLACE FUNCTION public.optical_create_work_order_tx(p_tenant_id uuid, p_branch_id uuid, p_actor uuid, p_seller_id uuid, p_customer_id uuid, p_eye_exam_id uuid, p_items jsonb, p_discount_lak numeric, p_request_id uuid, p_due_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_note text DEFAULT NULL::text)
 RETURNS TABLE(work_order_id uuid, duplicate_request boolean)
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_id uuid; v_bin record; v_entry record;
  v_qty integer; v_subtotal numeric(18,2):=0; v_discount numeric(18,2);
  v_entries jsonb:='[]'::jsonb; v_existing uuid; v_payload_hash text;
begin
  if p_request_id is null or p_actor is null or p_tenant_id is null or p_branch_id is null then
    raise exception 'OPTICAL_SCOPE_REQUIRED';
  end if;
  if not exists (
    select 1 from public.users_profiles u
    join public.user_branch_roles r on r.user_id=u.id
    where u.id=p_actor and u.is_active and u.archived_at is null
      and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
      and r.role::text in ('owner','manager','staff')
  ) then raise exception 'OPTICAL_ACTOR_NOT_AUTHORIZED'; end if;
  -- Refuse ambiguous overlapping contracts rather than granting access based
  -- on one of multiple active agreements.
  if (select count(*) from public.tenant_subscription_contracts c
      where c.tenant_id=p_tenant_id and c.status in ('active','trial')
      and (c.ended_at is null or c.ended_at>now())) <> 1
  then raise exception 'OPTICAL_CONTRACT_AMBIGUOUS'; end if;
  if p_seller_id is not null and not exists(
    select 1 from public.users_profiles u
    join public.user_branch_roles r on r.user_id=u.id where u.id=p_seller_id
      and u.is_active and u.archived_at is null and r.tenant_id=p_tenant_id
      and r.branch_id=p_branch_id and r.role::text in('owner','manager','staff')
  ) then raise exception 'OPTICAL_SELLER_SCOPE_INVALID'; end if;
  if not exists (
    select 1 from public.tenant_subscription_contracts c
    join public.subscription_packages pkg on pkg.id=c.package_id
    where c.tenant_id=p_tenant_id and c.status in ('active','trial')
      and (c.ended_at is null or c.ended_at>now())
      and lower(pkg.code)='custom'
      and c.metadata->'sales_modes'->>'optical_retail'='true'
      and c.metadata->'custom_features'->>'optical_work_orders'='true'
  ) then raise exception 'OPTICAL_WORK_ORDERS_NOT_APPROVED'; end if;
  -- A repeated UUID with different items, discount or customer must NOT be
  -- mistaken for a successful replay, even when the request races.
  v_payload_hash:=md5(jsonb_build_object('customer',p_customer_id,'exam',p_eye_exam_id,
    'items',p_items,'seller',coalesce(p_seller_id,p_actor),'discount',coalesce(p_discount_lak,0),'due_at',p_due_at,
    'note',coalesce(p_note,''))::text);
  perform pg_advisory_xact_lock(hashtextextended(
    p_tenant_id::text||':'||p_branch_id::text||':'||p_request_id::text, 0));
  select w.id into v_existing from public.optical_work_orders w
  where w.tenant_id=p_tenant_id and w.branch_id=p_branch_id
    and w.request_id=p_request_id and w.request_payload_hash=v_payload_hash;
  if found then return query select v_existing,true; return; end if;
  if exists(select 1 from public.optical_work_orders w
    where w.tenant_id=p_tenant_id and w.branch_id=p_branch_id and w.request_id=p_request_id)
    then raise exception 'OPTICAL_CREATE_IDEMPOTENCY_CONFLICT'; end if;
  if not exists(select 1 from public.optical_customers c where c.id=p_customer_id
    and c.tenant_id=p_tenant_id and c.branch_id=p_branch_id and c.deleted_at is null) then
    raise exception 'OPTICAL_CUSTOMER_NOT_FOUND';
  end if;
  if p_eye_exam_id is not null and not exists(
    select 1 from public.optical_eye_exams e where e.id=p_eye_exam_id and e.customer_id=p_customer_id
    and e.tenant_id=p_tenant_id and e.branch_id=p_branch_id
  ) then raise exception 'OPTICAL_EYE_EXAM_SCOPE_INVALID'; end if;
  if jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_array_length(p_items)=0 or jsonb_array_length(p_items)>30 then
    raise exception 'OPTICAL_ITEMS_REQUIRED'; end if;
  if exists(select 1 from jsonb_array_elements(p_items) j
    group by j->>'product_id' having count(*)>1) then
    raise exception 'OPTICAL_DUPLICATE_PRODUCT'; end if;
  for v_entry in select value from jsonb_array_elements(p_items) order by value->>'product_id'
  loop
    if (v_entry.value->>'product_id') is null or
       (v_entry.value->>'quantity') !~ '^[1-9][0-9]{0,5}$' then
      raise exception 'OPTICAL_INVALID_ITEM';
    end if;
    v_qty:=(v_entry.value->>'quantity')::integer;
    select b.*,p.sku,p.name,p.price,p.stock_deduction_mode
      into v_bin from public.optical_stock_bins b
    join public.products p on p.id=b.product_id and p.tenant_id=b.tenant_id and p.branch_id=b.branch_id
    where b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
      and b.product_id=(v_entry.value->>'product_id')::uuid
      and p.is_active and p.deleted_at is null
    for update of b;
    if not found then raise exception 'OPTICAL_STOCK_BIN_NOT_FOUND'; end if;
    if v_bin.stock_deduction_mode<>'unit_only'
      or exists(select 1 from public.recipes r where r.tenant_id=p_tenant_id
                and r.branch_id=p_branch_id and r.product_id=v_bin.product_id)
      or v_bin.price<>v_bin.unit_price
      or v_bin.currency_code<>'LAK' then
      raise exception 'OPTICAL_LEGACY_RECIPE_OR_PRICE_REQUIRES_STOCK_CUTOVER'; end if;
    if v_bin.on_hand-v_bin.reserved < v_qty then raise exception 'OPTICAL_INSUFFICIENT_AVAILABLE_STOCK'; end if;
    v_subtotal:=v_subtotal+v_qty*v_bin.unit_price;
    v_entries:=v_entries||jsonb_build_array(jsonb_build_object(
      'bin_id',v_bin.id,'product_id',v_bin.product_id,'sku',v_bin.sku,
      'name',v_bin.name,'quantity',v_qty,'unit_price',v_bin.unit_price));
  end loop;
  v_discount:=coalesce(p_discount_lak,0);
  if v_discount<0 or v_discount<>trunc(v_discount) or v_discount>=v_subtotal then
    raise exception 'OPTICAL_DISCOUNT_INVALID'; end if;
  insert into public.optical_work_orders(tenant_id,branch_id,customer_id,eye_exam_id,
    seller_id,request_id,request_payload_hash,status,currency_code,
    subtotal,discount_amount,total_amount,due_at,note)
  values(p_tenant_id,p_branch_id,p_customer_id,p_eye_exam_id,coalesce(p_seller_id,p_actor),p_request_id,
    v_payload_hash,'received','LAK',v_subtotal,v_discount,v_subtotal-v_discount,p_due_at,left(p_note,1000))
  returning id into v_id;
  for v_entry in select value from jsonb_array_elements(v_entries)
  loop
    v_qty:=(v_entry.value->>'quantity')::integer;
    update public.optical_stock_bins b set reserved=b.reserved+v_qty,updated_at=now()
      where b.id=(v_entry.value->>'bin_id')::uuid and b.tenant_id=p_tenant_id and b.branch_id=p_branch_id
        and b.on_hand-b.reserved>=v_qty;
    if not found then raise exception 'OPTICAL_STOCK_CHANGED_CONCURRENTLY'; end if;
    insert into public.optical_work_order_lines(tenant_id,branch_id,work_order_id,stock_bin_id,
      product_id,sku_snapshot,description_snapshot,quantity,unit_price)
    values(p_tenant_id,p_branch_id,v_id,(v_entry.value->>'bin_id')::uuid,
      (v_entry.value->>'product_id')::uuid,v_entry.value->>'sku',
      v_entry.value->>'name',v_qty,(v_entry.value->>'unit_price')::numeric);
    insert into public.optical_stock_reservations(tenant_id,branch_id,work_order_id,stock_bin_id,quantity)
    values(p_tenant_id,p_branch_id,v_id,(v_entry.value->>'bin_id')::uuid,v_qty);
  end loop;
  insert into public.optical_work_order_events(
    tenant_id,branch_id,work_order_id,request_id,previous_status,next_status,actor_id)
    values(p_tenant_id,p_branch_id,v_id,p_request_id,null,'received',p_actor);
  return query select v_id,false;
end;
$function$;
CREATE OR REPLACE FUNCTION public.optical_post_deposit_tx(p_tenant_id uuid, p_branch_id uuid, p_work_order_id uuid, p_actor uuid, p_shift_id uuid, p_request_id uuid, p_amount_lak numeric, p_method text, p_transfer_reference text DEFAULT NULL::text, p_verified_by uuid DEFAULT NULL::uuid)
 RETURNS TABLE(payment_id uuid, paid_total numeric, remaining_amount numeric, duplicate_request boolean)
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
 v_order public.optical_work_orders%rowtype; v_existing public.optical_payment_ledger%rowtype;
 v_id uuid; v_paid numeric(18,2);
begin
 if p_actor is null or p_request_id is null then raise exception 'OPTICAL_PAYMENT_SCOPE_REQUIRED'; end if;
 if not exists(select 1 from public.shifts s where s.id=p_shift_id
   and s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.status::text='open')
 then raise exception 'OPTICAL_SHIFT_NOT_ACTIVE'; end if;
 if not exists(select 1 from public.users_profiles u
    join public.user_branch_roles r on r.user_id=u.id where u.id=p_actor
    and u.is_active and u.archived_at is null
    and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
    and r.role::text in ('owner','manager','staff')) then
   raise exception 'OPTICAL_PAYMENT_ACTOR_DENIED'; end if;
 if (select count(*) from public.tenant_subscription_contracts c
     where c.tenant_id=p_tenant_id and c.status in ('active','trial')
       and (c.ended_at is null or c.ended_at>now())) <> 1
 then raise exception 'OPTICAL_CONTRACT_AMBIGUOUS'; end if;
 if not exists(select 1 from public.tenant_subscription_contracts c
   join public.subscription_packages pkg on pkg.id=c.package_id
   where c.tenant_id=p_tenant_id and c.status in ('active','trial')
     and (c.ended_at is null or c.ended_at>now()) and lower(pkg.code)='custom'
     and c.metadata->'sales_modes'->>'optical_retail'='true'
     and c.metadata->'custom_features'->>'optical_deposit'='true') then
   raise exception 'OPTICAL_DEPOSIT_NOT_APPROVED'; end if;
 select * into v_order from public.optical_work_orders
  where id=p_work_order_id and tenant_id=p_tenant_id and branch_id=p_branch_id for update;
 if not found then raise exception 'OPTICAL_BILL_NOT_FOUND'; end if;
 select * into v_existing from public.optical_payment_ledger
   where tenant_id=p_tenant_id and branch_id=p_branch_id and request_id=p_request_id;
 if found then
   if v_existing.work_order_id<>p_work_order_id or v_existing.amount<>p_amount_lak
       or v_existing.method<>p_method or v_existing.shift_id<>p_shift_id
       or v_existing.received_by<>p_actor
       or (p_method='bank_transfer' and (
          v_existing.reference_no is distinct from nullif(left(trim(p_transfer_reference),120),'')
          or v_existing.verified_by is distinct from p_verified_by))
       then raise exception 'OPTICAL_IDEMPOTENCY_CONFLICT'; end if;
   return query select v_existing.id,v_order.paid_total,v_order.total_amount-v_order.paid_total,true;
   return;
 end if;
 if v_order.status in ('cancelled','collected') or v_order.paid_total>=v_order.total_amount then
   raise exception 'OPTICAL_BILL_PAID_OR_TERMINAL'; end if;
 if p_amount_lak is null or p_amount_lak<=0 or p_amount_lak<>trunc(p_amount_lak)
   or p_amount_lak>v_order.total_amount-v_order.paid_total then
   raise exception 'OPTICAL_PAYMENT_AMOUNT_INVALID'; end if;
 if p_method not in ('cash','bank_transfer') then raise exception 'OPTICAL_PAYMENT_METHOD_DENIED'; end if;
 if p_method='bank_transfer' then
   if length(coalesce(trim(p_transfer_reference),''))<6
      or p_verified_by is null
      or not exists(select 1 from public.user_branch_roles r
          join public.users_profiles u on u.id=r.user_id
          where r.user_id=p_verified_by and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
          and r.role::text in ('owner','manager') and u.is_active and u.archived_at is null) then
     raise exception 'OPTICAL_TRANSFER_REQUIRES_MANAGER_VERIFICATION'; end if;
 end if;
 v_paid:=v_order.paid_total+p_amount_lak;
 insert into public.optical_payment_ledger(
    tenant_id,branch_id,work_order_id,shift_id,request_id,currency_code,method,
    amount,cumulative_paid,reference_no,verified_by,received_by)
 values(p_tenant_id,p_branch_id,p_work_order_id,p_shift_id,p_request_id,'LAK',p_method,
    p_amount_lak,v_paid,nullif(left(trim(p_transfer_reference),120),''),p_verified_by,p_actor)
 returning id into v_id;
 update public.optical_work_orders
   set paid_total=v_paid,updated_at=now()
   where id=p_work_order_id and tenant_id=p_tenant_id and branch_id=p_branch_id;
 return query select v_id,v_paid,v_order.total_amount-v_paid,false;
end;
$function$;

revoke all on function public.optical_create_work_order_tx(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,timestamptz,text),public.optical_post_deposit_tx(uuid,uuid,uuid,uuid,uuid,uuid,numeric,text,text,uuid) from public,anon,authenticated;
grant execute on function public.optical_create_work_order_tx(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,timestamptz,text),public.optical_post_deposit_tx(uuid,uuid,uuid,uuid,uuid,uuid,numeric,text,text,uuid) to service_role;
