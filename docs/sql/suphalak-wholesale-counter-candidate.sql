-- Suphalak 679051 / branch 001 only. Candidate; never run against live DB
-- until the exact migration and release have been approved separately.
-- Installation leaves the release OFF. Existing POS trigger remains authoritative.
begin;
do $guard$
begin
  if md5(pg_get_functiondef('app.enforce_non_delivery_catalog_unit_price()'::regprocedure)) <> '8e212fc42d22d382c7739966d18efa6e'
     or md5(pg_get_functiondef('app.create_pos_order_tx(uuid,uuid,uuid,uuid,public.order_type,text,uuid,text,text,text,numeric,numeric,numeric,text,numeric,numeric,numeric,numeric,numeric,numeric,numeric,text,text,jsonb,text,text)'::regprocedure)) <> '5e128ef6be57907e4639bb2f094240be'
     or current_user <> 'postgres' then
    raise exception 'SUPHALAK_WHOLESALE_SCHEMA_DRIFT';
  end if;
end $guard$;
create table app.suphalak_wholesale_release_v1 (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false
);
insert into app.suphalak_wholesale_release_v1(singleton) values(true);
create table app.suphalak_wholesale_permit_v1 (
  tx_id bigint not null,
  request_id text not null,
  line_no int not null,
  product_id uuid not null,
  quantity numeric not null,
  unit_price numeric not null,
  primary key(tx_id,request_id,line_no)
);
create table app.suphalak_wholesale_request_v1 (
  request_id text primary key,
  actor_id uuid not null,
  shift_id uuid not null,
  request_hash text not null,
  order_id uuid not null unique
);
alter table app.suphalak_wholesale_release_v1 enable row level security;
alter table app.suphalak_wholesale_permit_v1 enable row level security;
alter table app.suphalak_wholesale_request_v1 enable row level security;
revoke all on app.suphalak_wholesale_release_v1,app.suphalak_wholesale_permit_v1,app.suphalak_wholesale_request_v1 from public,anon,authenticated,service_role;
create function public.suphalak_wholesale_ready_v1(p_tenant_id uuid,p_branch_id uuid)
returns boolean language sql stable security definer set search_path=pg_catalog,public,app as $$
  select coalesce(p_tenant_id='5abc8248-7218-43fa-8e93-a3c64b74b81e'::uuid
    and p_branch_id='deb0edfd-28eb-4e4f-ac2b-b31521818f71'::uuid
    and (select enabled from app.suphalak_wholesale_release_v1 where singleton),false)
$$;
revoke all on function public.suphalak_wholesale_ready_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.suphalak_wholesale_ready_v1(uuid,uuid) to service_role;

-- Surgically add a permit consumption branch to the exact verified source.
-- A permit is private, transaction-bound, order-request-bound and consumed once;
-- notes, metadata or a user-created GUC cannot authorize a price.
do $patch$
declare
  src text := pg_get_functiondef('app.enforce_non_delivery_catalog_unit_price()'::regprocedure);
  anchor text := '  if v_order_type <> ''delivery_manual''::public.order_type then';
  fragment text := $fragment$
  if tg_op = 'INSERT' and current_user = 'postgres'
     and new.tenant_id = '5abc8248-7218-43fa-8e93-a3c64b74b81e'::uuid
     and new.branch_id = 'deb0edfd-28eb-4e4f-ac2b-b31521818f71'::uuid
     and v_order_type = 'takeaway'::public.order_type
     and new.notes = 'ขายส่ง' and not (coalesce(new.metadata,'{}'::jsonb) ? 'native_selection') then
    delete from app.suphalak_wholesale_permit_v1 permit
    where (permit.tx_id,permit.request_id,permit.line_no) = (
      select p.tx_id,p.request_id,p.line_no
      from app.suphalak_wholesale_permit_v1 p
      join public.orders o on o.id=new.order_id and o.tenant_id=new.tenant_id
        and o.branch_id=new.branch_id and o.request_id=p.request_id
      where p.tx_id=txid_current() and p.product_id=new.product_id
        and p.quantity=new.quantity and p.unit_price=new.unit_price
      order by p.line_no limit 1
    );
    if found then
      new.line_total := round(new.unit_price * new.quantity,2);
      return new;
    end if;
  end if;

$fragment$;
begin
  if length(src)-length(replace(src,anchor,'')) <> length(anchor) then
    raise exception 'SUPHALAK_WHOLESALE_TRIGGER_ANCHOR_DRIFT';
  end if;
  execute replace(src,anchor,fragment||anchor);
end $patch$;

-- The service-role entry point inherits the existing atomic stock writer.
-- Server-authenticated actor, shift and session are rechecked here; product
-- prices are locked and validated at order creation, not accepted from clients.
create function public.create_suphalak_wholesale_order_tx_v1(
  p_tenant_id uuid,p_branch_id uuid,p_shift_id uuid,p_created_by uuid,p_session_id uuid,
  p_customer_name text,p_notes text,p_app_total_amount numeric,p_discount_amount numeric,
  p_tax_total numeric,p_grand_total numeric,p_snapshot jsonb,p_items jsonb,p_request_id text,p_order_no text
) returns table(order_id uuid,order_no text,order_status text,created_at timestamptz,duplicate_request boolean)
language plpgsql security definer set search_path=pg_catalog,public,app,extensions set lock_timeout='5s'
as $fn$
declare
  item jsonb; product record; line_idx int:=0; wholesale_count int:=0;
  qty numeric; price numeric; min_qty numeric; wholesale_price numeric; special numeric;
  subtotal numeric:=0; fingerprint text; old_request record; created record;
begin
  if not public.suphalak_wholesale_ready_v1(p_tenant_id,p_branch_id) then
    raise exception 'RW_WHOLESALE_SCOPE_DENIED';
  end if;
  perform 1 from app.suphalak_wholesale_release_v1 where singleton and enabled for share;
  if not found then raise exception 'RW_WHOLESALE_SCOPE_DENIED'; end if;
  if p_request_id is null or p_request_id !~ '^pos-sale-rw-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'RW_WHOLESALE_REQUEST_REQUIRED';
  end if;
  perform 1 from public.pos_sessions s
    where s.id=p_session_id and s.tenant_id=p_tenant_id and s.branch_id=p_branch_id
      and s.user_id=p_created_by and s.shift_id=p_shift_id and s.status='active'
      and s.revoked_at is null and s.expires_at>clock_timestamp() for share;
  if not found then raise exception 'RW_WHOLESALE_SESSION_DENIED'; end if;
  perform 1 from public.shifts s where s.id=p_shift_id and s.tenant_id=p_tenant_id
    and s.branch_id=p_branch_id and s.status='open' for share;
  if not found then raise exception 'SHIFT_NOT_OPEN'; end if;
  if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 500
     or p_snapshot is null or jsonb_typeof(p_snapshot)<>'object'
     or p_app_total_amount is null or p_discount_amount is null or p_tax_total is null or p_grand_total is null
     or p_discount_amount not between 0 and 9999999999.99 or p_tax_total not between 0 and 9999999999.99
     or p_grand_total not between 0 and 9999999999.99 or p_app_total_amount not between 0 and 9999999999.99
     or p_grand_total<>p_app_total_amount-p_discount_amount+p_tax_total then
    raise exception 'RW_WHOLESALE_INVALID_TOTAL';
  end if;
  -- A concurrent retry cannot create a second order. Scope and payload must
  -- match the original; do not allow a retry to rewrite financial snapshots.
  perform pg_advisory_xact_lock(hashtextextended('suphalak-wholesale:'||p_request_id,0));
  fingerprint := encode(sha256(convert_to(jsonb_build_array(p_created_by,p_shift_id,p_customer_name,p_notes,p_app_total_amount,
    p_discount_amount,p_tax_total,p_grand_total,p_snapshot,p_items)::text,'UTF8')),'hex');
  select r.* into old_request from app.suphalak_wholesale_request_v1 r where r.request_id=p_request_id;
  if found then
    if old_request.actor_id<>p_created_by or old_request.shift_id<>p_shift_id or old_request.request_hash<>fingerprint then
      raise exception 'RW_WHOLESALE_REQUEST_CONFLICT';
    end if;
    return query select o.id,o.order_no,o.status::text,o.created_at,true from public.orders o
      where o.id=old_request.order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id;
    if not found then raise exception 'RW_WHOLESALE_REQUEST_MISSING'; end if;
    return;
  end if;
  if exists(select 1 from public.orders o where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.request_id=p_request_id) then
    raise exception 'RW_WHOLESALE_REQUEST_CONFLICT';
  end if;
  -- Lock products in deterministic order to avoid stale-price races.
  perform 1 from public.products pr where pr.tenant_id=p_tenant_id and pr.branch_id=p_branch_id
    and pr.id in (select (x->>'product_id')::uuid from jsonb_array_elements(p_items) x)
    order by pr.id for share;
  for item in select value from jsonb_array_elements(p_items) loop
    line_idx:=line_idx+1;
    if jsonb_typeof(item)<>'object' or item ? 'native_selection'
       or coalesce(item->>'quantity','') !~ '^[0-9]{1,4}$'
       or coalesce(item->>'unit_price','') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' then
      raise exception 'RW_WHOLESALE_INVALID_LINE';
    end if;
    qty:=(item->>'quantity')::numeric; price:=(item->>'unit_price')::numeric;
    if qty not between 1 and 9999 then raise exception 'RW_WHOLESALE_INVALID_LINE'; end if;
    select pr.id,pr.price,pr.metadata,pr.stock_deduction_mode into product from public.products pr
      where pr.id=(item->>'product_id')::uuid and pr.tenant_id=p_tenant_id and pr.branch_id=p_branch_id
        and pr.is_active and pr.deleted_at is null;
    if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;
    if product.stock_deduction_mode::text is distinct from 'recipe_deduction' or not exists(
      select 1 from public.recipes r where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
        and r.product_id=product.id and r.quantity_per_item>0
    ) then raise exception 'RW_WHOLESALE_STOCK_MAPPING_REQUIRED'; end if;
    if item ? 'rw_price_mode' then
      if item->>'rw_price_mode' is distinct from 'wholesale' or item->>'notes' is distinct from 'ขายส่ง'
         or coalesce(product.metadata->>'rw_wholesale_price','') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
         or coalesce(nullif(product.metadata->>'rw_wholesale_min_pieces',''),'1') !~ '^[0-9]{1,4}$' then
        raise exception 'RW_WHOLESALE_PRICE_INVALID';
      end if;
      wholesale_price:=(product.metadata->>'rw_wholesale_price')::numeric;
      min_qty:=coalesce(nullif(product.metadata->>'rw_wholesale_min_pieces',''),'1')::numeric;
      if wholesale_price<=0 or wholesale_price>product.price or price<>wholesale_price
         or min_qty not between 1 and 9999 or qty<min_qty then
        raise exception 'RW_WHOLESALE_PRICE_CHANGED';
      end if;
      wholesale_count:=wholesale_count+1;
      insert into app.suphalak_wholesale_permit_v1 values(txid_current(),p_request_id,line_idx,product.id,qty,price);
    else
      special:=case when jsonb_typeof(product.metadata->'special_price')='number'
        and (product.metadata->>'special_price')::numeric>=0 then round((product.metadata->>'special_price')::numeric,2) end;
      if item->>'notes'='ขายส่ง' or (price is distinct from product.price and price is distinct from special) then
        raise exception 'RW_RETAIL_PRICE_CHANGED';
      end if;
    end if;
    subtotal:=subtotal+qty*price;
  end loop;
  if wholesale_count=0 or subtotal<>p_app_total_amount or p_discount_amount>subtotal then
    raise exception 'RW_WHOLESALE_INVALID_TOTAL';
  end if;
  select * into strict created from app.create_pos_order_tx(
    p_tenant_id,p_branch_id,p_shift_id,p_created_by,'takeaway','walk_home',null,null,p_customer_name,p_notes,
    p_app_total_amount,p_discount_amount,0,p_items=>p_items,p_request_id=>p_request_id,p_order_no=>p_order_no
  );
  if created.duplicate_request or exists(select 1 from app.suphalak_wholesale_permit_v1 p where p.tx_id=txid_current() and p.request_id=p_request_id) then
    raise exception 'RW_WHOLESALE_PERMIT_NOT_CONSUMED';
  end if;
  update public.orders o set tax_total=p_tax_total,grand_total=p_grand_total,total_amount=p_grand_total,metadata=p_snapshot
    where o.id=created.order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id;
  if not found then raise exception 'RW_WHOLESALE_ORDER_MISSING'; end if;
  insert into app.suphalak_wholesale_request_v1 values(p_request_id,p_created_by,p_shift_id,fingerprint,created.order_id);
  return query select created.order_id,created.order_no,created.order_status,created.created_at,false;
end $fn$;
revoke all on function public.create_suphalak_wholesale_order_tx_v1(uuid,uuid,uuid,uuid,uuid,text,text,numeric,numeric,numeric,numeric,jsonb,jsonb,text,text) from public,anon,authenticated;
grant execute on function public.create_suphalak_wholesale_order_tx_v1(uuid,uuid,uuid,uuid,uuid,text,text,numeric,numeric,numeric,numeric,jsonb,jsonb,text,text) to service_role;
commit;
