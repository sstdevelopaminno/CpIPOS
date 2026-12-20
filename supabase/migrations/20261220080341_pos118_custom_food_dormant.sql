-- REVIEW PROPOSAL ONLY. Rehearse in disposable PostgreSQL; do not run on live DB.
-- Generate migration with Supabase CLI after approval and full schema-history check.
-- No activation or price defaults. Existing kitchen function is preserved except for
-- an early return on a positively identified Custom POS-118 cashier order.
begin;
-- Fail instead of waiting behind live checkout transactions.
set local lock_timeout = '2s';
set local statement_timeout = '15s';
create table public.pos118_custom_food_policy (
  tenant_id uuid not null,
  branch_id uuid not null,
  device_id uuid not null,
  enabled boolean not null default false,
  primary key (tenant_id,branch_id,device_id),
  constraint pos118_custom_food_policy_scope check (
    tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    and device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid
  )
);
alter table public.pos118_custom_food_policy enable row level security;
revoke all on public.pos118_custom_food_policy from public, anon, authenticated, service_role;
grant select on public.pos118_custom_food_policy to service_role;
-- Trusted, immutable proof of order origin; a borrowed shift is not device authentication.
create table public.pos118_food_order_origin (
  order_id uuid primary key references public.orders(id) on delete cascade,
  tenant_id uuid not null check (tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
  branch_id uuid not null check (branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
  shift_id uuid not null,
  session_id uuid not null,
  device_id uuid not null check (device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid)
);
alter table public.pos118_food_order_origin enable row level security;
revoke all on public.pos118_food_order_origin from public,anon,authenticated,service_role;
grant select on public.pos118_food_order_origin to service_role;
-- Only the service-only wrapper can create transaction-local authority. Neither
-- a browser-writable order column nor a custom GUC can manufacture it.
create table app.pos118_food_tx_context (
  transaction_id bigint primary key,
  session_id uuid not null,
  shift_id uuid not null,
  user_id uuid not null,
  request_id text not null
);
alter table app.pos118_food_tx_context enable row level security;
revoke all on app.pos118_food_tx_context from public,anon,authenticated,service_role;
create function app.capture_pos118_food_order_origin() returns trigger
language plpgsql security definer set search_path to 'pg_catalog','public','app' as $origin$
declare c app.pos118_food_tx_context%rowtype;
begin
  select * into c from app.pos118_food_tx_context where transaction_id=txid_current();
  if not found then return new; end if;
  if new.tenant_id<>'81c69db0-930a-4312-9319-80fcf61b4449'::uuid
     or new.branch_id<>'98845064-c288-42ad-bf7c-80185e40c90b'::uuid
     or new.shift_id is distinct from c.shift_id or new.created_by is distinct from c.user_id
     or new.request_id is distinct from c.request_id
     or not coalesce((new.order_type::text='dine_in' and new.channel='storefront')
                    or (new.order_type::text='takeaway' and new.channel='walk_home'),false)
  then raise exception 'POS118_ORIGIN_MISMATCH'; end if;
  insert into public.pos118_food_order_origin values(new.id,new.tenant_id,new.branch_id,new.shift_id,c.session_id,
      '03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid);
  return new;
end;
$origin$;
revoke all on function app.capture_pos118_food_order_origin() from public,anon,authenticated,service_role;
create trigger pos118_food_order_origin after insert on public.orders for each row
when (new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid)
execute function app.capture_pos118_food_order_origin();

-- Calls the existing canonical stock/order transaction, with provenance recorded
-- before the first order item is inserted. No new direct-insert fallback.
create function public.create_pos118_food_order_tx(p_session_id uuid,p_args jsonb)
returns table(order_id uuid,order_no text,order_status text,created_at timestamptz,duplicate_request boolean)
language plpgsql security definer set search_path to 'pg_catalog','public','app' as $create$
declare s public.pos_sessions%rowtype; r record; req text:=p_args->>'p_request_id';
  tbl public.table_bill_sessions%rowtype; snap jsonb:=p_args->'p_financial_snapshot';
  v_tax numeric; v_total numeric; v_table uuid:=(p_args->>'p_table_id')::uuid;
begin
  if jsonb_typeof(p_args) is distinct from 'object' or nullif(btrim(req),'') is null or length(req)>256 then
    raise exception 'POS118_REQUEST_REQUIRED';
  end if;
  select * into s from public.pos_sessions ps
  where ps.id=p_session_id and ps.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    and ps.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    and ps.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and ps.device_code='POS-118'
    and ps.status='active' and ps.expires_at>now() for share;
  if not found or s.shift_id is null or s.tenant_id is distinct from (p_args->>'p_tenant_id')::uuid
     or s.branch_id is distinct from (p_args->>'p_branch_id')::uuid
     or s.user_id is distinct from (p_args->>'p_created_by')::uuid
     or s.shift_id is distinct from (p_args->>'p_shift_id')::uuid then
    raise exception 'POS118_SESSION_SCOPE_INVALID' using errcode='42501';
  end if;
  perform 1 from public.shifts sh where sh.id=s.shift_id and sh.tenant_id=s.tenant_id and sh.branch_id=s.branch_id
    and sh.device_code='POS-118' and sh.status='open' for share;
  if not found then raise exception 'POS118_SHIFT_NOT_OPEN'; end if;
  perform 1 from public.pos118_custom_food_policy p where p.tenant_id=s.tenant_id and p.branch_id=s.branch_id
    and p.device_id=s.device_id and p.enabled for share;
  if not found then raise exception 'POS118_POLICY_DISABLED'; end if;
  if not coalesce((p_args->>'p_order_type'='dine_in' and p_args->>'p_channel'='storefront' and p_args->>'p_table_id' is not null)
      or (p_args->>'p_order_type'='takeaway' and p_args->>'p_channel'='walk_home' and p_args->>'p_table_id' is null),false)
     or p_args->>'p_external_order_code' is not null or coalesce((p_args->>'p_gp_amount')::numeric,0)<>0
  then raise exception 'POS118_ORDER_MODE_INVALID'; end if;
  -- Server-derived financial snapshot and table attachment must commit with
  -- the order and stock ledger, not in a later network-dependent step.
  if jsonb_typeof(snap) is distinct from 'object' or jsonb_typeof(snap->'tax_lines') is distinct from 'array' then
    raise exception 'POS118_FINANCIAL_SNAPSHOT_REQUIRED';
  end if;
  v_tax:=round((snap->>'tax_total')::numeric,2);
  v_total:=round((snap->>'grand_total')::numeric,2);
  if v_tax is null or v_total is null or v_tax<0 or v_total<0 then raise exception 'POS118_FINANCIAL_SNAPSHOT_INVALID'; end if;
  if v_table is not null then
    select * into tbl from public.table_bill_sessions bs
      where bs.tenant_id=s.tenant_id and bs.branch_id=s.branch_id and bs.table_id=v_table
        and bs.status in ('open','ordering') and bs.closed_at is null
      order by bs.opened_at desc limit 1 for update;
    if not found then raise exception 'TABLE_BILL_NOT_OPEN'; end if;
    if tbl.order_id is not null and not exists(
      select 1 from public.orders ord where ord.id=tbl.order_id and ord.tenant_id=s.tenant_id and ord.branch_id=s.branch_id
        and ord.request_id=req and ord.shift_id=s.shift_id
    ) then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
  end if;
  insert into app.pos118_food_tx_context values(txid_current(),s.id,s.shift_id,s.user_id,req);
  for r in select * from app.create_pos_order_tx(
    p_tenant_id=>s.tenant_id,p_branch_id=>s.branch_id,p_shift_id=>s.shift_id,p_created_by=>s.user_id,
    p_order_type=>(p_args->>'p_order_type')::public.order_type,p_channel=>p_args->>'p_channel',
    p_table_id=>(p_args->>'p_table_id')::uuid,p_external_order_code=>null,
    p_customer_name=>p_args->>'p_customer_name',p_notes=>p_args->>'p_notes',
    p_app_total_amount=>(p_args->>'p_app_total_amount')::numeric,
    p_discount_amount=>coalesce((p_args->>'p_discount_amount')::numeric,0),p_gp_amount=>0,
    p_items=>p_args->'p_items',p_request_id=>req,p_order_no=>p_args->>'p_order_no'
  ) loop
    if not exists(select 1 from public.pos118_food_order_origin x where x.order_id=r.order_id
        and x.tenant_id=s.tenant_id and x.branch_id=s.branch_id and x.shift_id=s.shift_id and x.device_id=s.device_id)
    then raise exception 'POS118_REQUEST_ORIGIN_CONFLICT'; end if;
    if not r.duplicate_request then
      update public.orders ord set tax_total=v_tax,grand_total=v_total,total_amount=v_total,
        metadata=coalesce(ord.metadata,'{}'::jsonb)||jsonb_build_object(
          'tax_lines',snap->'tax_lines','member_name',snap->'member_name','member_phone',snap->'member_phone',
          'member_code',snap->'member_code','member_points',snap->'member_points','member_stamps',snap->'member_stamps',
          'pos118_financial_snapshot_v1',true),updated_at=now()
      where ord.id=r.order_id and ord.tenant_id=s.tenant_id and ord.branch_id=s.branch_id;
      if not found then raise exception 'POS118_FINANCIAL_SNAPSHOT_FAILED'; end if;
      if v_table is not null then
        update public.table_bill_sessions bs set status='ordering',order_id=r.order_id,
          metadata=coalesce(bs.metadata,'{}'::jsonb)||jsonb_build_object('last_order_id',r.order_id,'last_order_no',r.order_no),
          updated_at=now()
          where bs.id=tbl.id and bs.tenant_id=s.tenant_id and bs.branch_id=s.branch_id
            and (bs.order_id is null or bs.order_id=r.order_id);
        if not found then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
        update public.dining_tables dt set status='ordering'
          where dt.id=v_table and dt.tenant_id=s.tenant_id and dt.branch_id=s.branch_id;
        if not found then raise exception 'TABLE_NOT_AVAILABLE'; end if;
      end if;
    end if;
    return query select r.order_id,r.order_no,r.order_status,r.created_at,r.duplicate_request;
  end loop;
  delete from app.pos118_food_tx_context where transaction_id=txid_current();
end;
$create$;
revoke all on function public.create_pos118_food_order_tx(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.create_pos118_food_order_tx(uuid,jsonb) to service_role;

-- Restricted replacement for both cashier modes. The existing web takeaway
-- delete/insert is non-atomic and the legacy dine-in RPC reconciles only Native
-- stock, so retain cancelled lines and reconcile the recipe ledger here.
create function public.replace_pos118_food_order_tx(p_session_id uuid,p_args jsonb)
returns table(order_id uuid,order_no text,order_status text,created_at timestamptz,total_amount numeric)
language plpgsql security definer set search_path to 'pg_catalog','public','app','extensions' as $replace$
declare
  s public.pos_sessions%rowtype; o public.orders%rowtype; tbl public.table_bill_sessions%rowtype;
  oid uuid:=(p_args->>'order_id')::uuid; tid uuid:=(p_args->>'table_id')::uuid;
  kind text:=p_args->>'order_type'; items jsonb:=p_args->'items';
  line jsonb; product public.products%rowtype; qty numeric; price numeric;
  v_subtotal numeric:=round((p_args->>'app_total_amount')::numeric,2);
  v_discount numeric:=round(coalesce((p_args->>'discount_amount')::numeric,0),2);
  v_tax numeric:=round(coalesce((p_args->>'tax_total')::numeric,0),2);
  v_total numeric:=round((p_args->>'grand_total')::numeric,2); stored_subtotal numeric;
  stock record; allow_negative boolean;
begin
  select * into s from public.pos_sessions ps where ps.id=p_session_id
    and ps.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    and ps.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    and ps.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and ps.device_code='POS-118'
    and ps.status='active' and ps.expires_at>now() for share;
  if not found or s.shift_id is null or s.shift_id is distinct from (p_args->>'shift_id')::uuid
    or s.user_id is distinct from (p_args->>'actor_user_id')::uuid then raise exception 'POS118_SESSION_SCOPE_INVALID' using errcode='42501'; end if;
  perform 1 from public.shifts sh where sh.id=s.shift_id and sh.tenant_id=s.tenant_id and sh.branch_id=s.branch_id
    and sh.device_code='POS-118' and sh.status='open' for share;
  if not found then raise exception 'POS118_SHIFT_NOT_OPEN'; end if;
  perform 1 from public.pos118_custom_food_policy p where p.tenant_id=s.tenant_id and p.branch_id=s.branch_id and p.device_id=s.device_id and p.enabled for share;
  if not found then raise exception 'POS118_POLICY_DISABLED'; end if;
  if not coalesce((kind='dine_in' and tid is not null) or (kind='takeaway' and tid is null),false)
    or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 200
    or v_subtotal is null or v_total is null or v_discount<0 or v_tax<0 or v_total<0
    or coalesce((p_args->>'gp_amount')::numeric,0)<>0
  then raise exception 'POS118_REPLACE_INVALID'; end if;
  if kind='dine_in' then
    select * into tbl from public.table_bill_sessions bs where bs.tenant_id=s.tenant_id and bs.branch_id=s.branch_id
      and bs.table_id=tid and bs.status in ('open','ordering') and bs.closed_at is null
      order by bs.opened_at desc limit 1 for update;
    if not found or tbl.order_id is distinct from oid then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
  end if;
  select * into o from public.orders ord where ord.id=oid and ord.tenant_id=s.tenant_id and ord.branch_id=s.branch_id for update;
  if not found or o.status::text<>'queued' or o.shift_id is distinct from s.shift_id or o.order_type::text is distinct from kind
    or o.table_id is distinct from tid or not coalesce((kind='dine_in' and o.channel='storefront') or (kind='takeaway' and o.channel='walk_home'),false)
    or not exists(select 1 from public.pos118_food_order_origin x where x.order_id=oid and x.tenant_id=s.tenant_id and x.branch_id=s.branch_id and x.shift_id=s.shift_id)
    or exists(select 1 from public.kitchen_tickets k where k.order_id=oid and k.tenant_id=s.tenant_id and k.branch_id=s.branch_id)
  then raise exception 'POS118_ORDER_ORIGIN_CONFLICT'; end if;
  if exists(select 1 from public.order_items oi where oi.order_id=oid and oi.tenant_id=s.tenant_id and oi.branch_id=s.branch_id and oi.quantity>0 and oi.metadata ? 'native_selection')
  then raise exception 'POS118_NATIVE_SELECTION_UNSUPPORTED'; end if;
  update public.order_items oi set quantity=0,line_total=0,
    metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('bill_line_state','cancelled','cancelled_quantity',oi.quantity,'pos_edit_cancelled_at',now())
    where oi.order_id=oid and oi.tenant_id=s.tenant_id and oi.branch_id=s.branch_id and oi.quantity>0;
  for line in select value from jsonb_array_elements(items) loop
    qty:=(line->>'quantity')::numeric; price:=(line->>'unit_price')::numeric;
    if qty is null or qty<=0 or qty>999 or round(qty,3)<>qty or price is null or price<0 or round(price,2)<>price
      or line ? 'native_selection' or line ? 'rw_price_mode' then raise exception 'POS118_LINE_INVALID'; end if;
    select * into product from public.products p where p.id=(line->>'product_id')::uuid and p.tenant_id=s.tenant_id and p.branch_id=s.branch_id and p.is_active;
    if not found then raise exception 'PRODUCT_NOT_FOUND'; end if;
    insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,name,metadata)
      values(gen_random_uuid(),s.tenant_id,s.branch_id,oid,product.id,qty,price,round(qty*price,2),line->>'notes',product.name,'{"source":"pos118_food_edit"}');
  end loop;
  select round(coalesce(sum(oi.line_total),0),2) into stored_subtotal from public.order_items oi
    where oi.order_id=oid and oi.tenant_id=s.tenant_id and oi.branch_id=s.branch_id and oi.quantity>0;
  if stored_subtotal<>v_subtotal then raise exception 'POS118_TOTAL_MISMATCH'; end if;
  select coalesce(b.allow_negative_stock,false) into allow_negative from public.branch_inventory_settings b where b.tenant_id=s.tenant_id and b.branch_id=s.branch_id limit 1;
  for stock in with desired as (
      select * from app.current_order_ingredient_requirements(s.tenant_id,s.branch_id,oid,kind::public.order_type)
    ), already as (
      select sm.ingredient_id,(-sum(sm.quantity_delta))::bigint qty from public.stock_movements sm
      where sm.tenant_id=s.tenant_id and sm.branch_id=s.branch_id and sm.ref_table='orders' and sm.ref_id=oid
        and sm.movement_type in ('sale_deduction','sale_void_restore') group by sm.ingredient_id
    )
    select coalesce(d.ingredient_id,a.ingredient_id) ingredient_id,coalesce(d.required_qty_grams,0)-coalesce(a.qty,0) delta
    from desired d full join already a on a.ingredient_id=d.ingredient_id
    where coalesce(d.required_qty_grams,0)<>coalesce(a.qty,0) order by coalesce(d.ingredient_id,a.ingredient_id)
  loop
    update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-stock.delta,0)
      where i.id=stock.ingredient_id and i.tenant_id=s.tenant_id and i.branch_id=s.branch_id
      and (stock.delta<=0 or coalesce(allow_negative,false) or i.quantity_on_hand>=stock.delta);
    if not found then raise exception 'POS118_STOCK_UNAVAILABLE:%',stock.ingredient_id; end if;
    insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
      values(s.tenant_id,s.branch_id,stock.ingredient_id,case when stock.delta>0 then 'sale_deduction'::public.stock_movement_type else 'sale_void_restore'::public.stock_movement_type end,
      -stock.delta,'POS118 food edit stock reconciliation','orders',oid,s.user_id,null);
  end loop;
  update public.orders ord set subtotal=v_subtotal,discount_amount=v_discount,gp_amount=0,tax_total=v_tax,grand_total=v_total,total_amount=v_total,
    metadata=coalesce(ord.metadata,'{}'::jsonb)||jsonb_build_object('tax_lines',coalesce(p_args->'tax_lines','[]'::jsonb),
      'member_name',p_args->'member_name','member_phone',p_args->'member_phone','member_code',p_args->'member_code',
      'member_points',p_args->'member_points','member_stamps',p_args->'member_stamps','updated_from','pos118_food_edit'),updated_at=now()
    where ord.id=oid and ord.tenant_id=s.tenant_id and ord.branch_id=s.branch_id returning * into o;
  if kind='dine_in' then
    update public.table_bill_sessions bs set status='ordering',metadata=coalesce(bs.metadata,'{}'::jsonb)||jsonb_build_object('last_order_id',oid,'last_order_no',o.order_no),updated_at=now() where bs.id=tbl.id;
  end if;
  return query select o.id,o.order_no,o.status::text,o.created_at,o.total_amount;
end;
$replace$;
revoke all on function public.replace_pos118_food_order_tx(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.replace_pos118_food_order_tx(uuid,jsonb) to service_role;

-- Store manager-controlled option prices outside the broadly writable ingredients table.
create table public.pos118_custom_ingredient_prices (
  tenant_id uuid not null,
  branch_id uuid not null,
  ingredient_id uuid not null references public.ingredients(id) on delete cascade,
  price_satang integer not null check (price_satang between 0 and 9999999),
  primary key (tenant_id,branch_id,ingredient_id),
  constraint pos118_custom_ingredient_prices_scope check (
    tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    and branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
  )
);
create index pos118_custom_ingredient_prices_ingredient_idx on public.pos118_custom_ingredient_prices(ingredient_id);
alter table public.pos118_custom_ingredient_prices enable row level security;
revoke all on public.pos118_custom_ingredient_prices from public, anon, authenticated, service_role;
grant select,insert,update on public.pos118_custom_ingredient_prices to service_role;
create function app.validate_pos118_custom_ingredient_price_scope() returns trigger
 language plpgsql set search_path to 'pg_catalog','public','app' as $scope$
begin
  if not exists(select 1 from public.ingredients i where i.id=new.ingredient_id
    and i.tenant_id=new.tenant_id and i.branch_id=new.branch_id) then
    raise exception 'POS118_INGREDIENT_SCOPE_INVALID' using errcode='23514';
  end if;
  return new;
end;
$scope$;
revoke all on function app.validate_pos118_custom_ingredient_price_scope() from public,anon,authenticated;
grant execute on function app.validate_pos118_custom_ingredient_price_scope() to service_role;
create trigger pos118_custom_ingredient_price_scope before insert or update on public.pos118_custom_ingredient_prices
 for each row execute function app.validate_pos118_custom_ingredient_price_scope();
-- Abort on any drift; do not overwrite a newer production function.
do $guard$
begin
 if pg_get_functiondef('app.enqueue_kitchen_order(uuid,uuid,uuid,text,text,uuid[])'::regprocedure) <> $expected$CREATE OR REPLACE FUNCTION app.enqueue_kitchen_order(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_event_key text, p_action text DEFAULT 'new'::text, p_order_item_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(kitchen_ticket_id uuid, zone_id uuid, print_job_id uuid, queue_no integer, round_no integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_order public.orders%rowtype;
  v_zone_id uuid;
  v_ticket_id uuid;
  v_order_queue_no integer;
  v_round_no integer;
  v_zone_max_round integer;
begin
  if p_event_key is null or btrim(p_event_key) = '' then raise exception 'KITCHEN_EVENT_KEY_REQUIRED'; end if;
  if p_action not in ('new','add','cancel','reprint') then raise exception 'KITCHEN_ACTION_INVALID'; end if;

  select * into v_order
  from public.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id and o.branch_id = p_branch_id;
  if not found then raise exception 'KITCHEN_ORDER_NOT_FOUND'; end if;

  select kt.queue_no into v_order_queue_no
  from public.kitchen_tickets kt
  where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.order_id = p_order_id and kt.queue_no is not null
  order by kt.created_at, kt.id
  limit 1;

  for v_zone_id in
    with base_items as (
      select oi.id as order_item_id, oi.product_id, p.category
      from public.order_items oi
      join public.products p on p.id = oi.product_id and p.tenant_id = oi.tenant_id and p.branch_id = oi.branch_id
      where oi.tenant_id = p_tenant_id and oi.branch_id = p_branch_id and oi.order_id = p_order_id
        and (p_order_item_ids is null or oi.id = any(p_order_item_ids))
    ), candidates as (
      select bi.order_item_id, r.zone_id,
             case when r.product_id = bi.product_id then 1 when r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category) then 2 else 3 end as precedence,
             r.priority, r.created_at, r.id as route_id
      from base_items bi
      join public.kitchen_routing_rules r on r.tenant_id = p_tenant_id and r.branch_id = p_branch_id and r.is_active = true
       and (r.product_id = bi.product_id or (r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category)) or (r.product_id is null and r.category_name is null))
      join public.kitchen_zones z on z.id = r.zone_id and z.tenant_id = r.tenant_id and z.branch_id = r.branch_id and z.is_active = true
    ), ranked as (
      select c.*, row_number() over (partition by c.order_item_id order by c.precedence, c.priority, c.created_at, c.route_id) as route_rank
      from candidates c
    )
    select distinct r.zone_id from ranked r where r.route_rank = 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || ':' || p_branch_id::text || ':' || p_order_id::text || ':' || v_zone_id::text, 0));
    v_ticket_id := null;
    v_round_no := null;

    select kt.id, kt.round_no into v_ticket_id, v_round_no
    from public.kitchen_tickets kt
    where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.event_key = p_event_key and kt.zone_id = v_zone_id;

    if v_ticket_id is null and p_action = 'reprint' then
      select kt.id, kt.round_no into v_ticket_id, v_round_no
      from public.kitchen_tickets kt
      where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.order_id = p_order_id and kt.zone_id = v_zone_id
      order by kt.round_no desc, kt.created_at desc
      limit 1;
    end if;

    if v_ticket_id is null and p_action <> 'reprint' then
      select max(kt.round_no) into v_zone_max_round
      from public.kitchen_tickets kt
      where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.order_id = p_order_id and kt.zone_id = v_zone_id;

      if p_action = 'add' then
        v_round_no := coalesce(v_zone_max_round, 0) + 1;
      elsif p_action = 'cancel' then
        v_round_no := greatest(1, coalesce(v_zone_max_round, 1));
      else
        v_round_no := case when v_zone_max_round is null then 1 else v_zone_max_round + 1 end;
      end if;

      insert into public.kitchen_tickets as inserted_ticket(
        tenant_id, branch_id, order_id, zone_id, event_key, event_type, status,
        queue_no, round_no, order_no, order_type, table_id, customer_name,
        order_notes, metadata
      )
      values (
        p_tenant_id, p_branch_id, p_order_id, v_zone_id, p_event_key, p_action,
        'queued', v_order_queue_no, v_round_no, v_order.order_no,
        v_order.order_type::text, v_order.table_id, v_order.customer_name,
        v_order.notes,
        jsonb_build_object('source','app.enqueue_kitchen_order','queue_source','trg_kitchen_ticket_queue_no')
      )
      on conflict on constraint kitchen_tickets_tenant_id_branch_id_event_key_zone_id_key do nothing
      returning inserted_ticket.id, inserted_ticket.queue_no, inserted_ticket.round_no
      into v_ticket_id, v_order_queue_no, v_round_no;

      if v_ticket_id is null then
        select kt.id, kt.queue_no, kt.round_no into v_ticket_id, v_order_queue_no, v_round_no
        from public.kitchen_tickets kt
        where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.event_key = p_event_key and kt.zone_id = v_zone_id;
      end if;

      insert into public.kitchen_ticket_items(
        tenant_id, branch_id, kitchen_ticket_id, order_item_id, product_id,
        action, product_name, category_name, quantity, notes, metadata
      )
      with base_items as (
        select oi.id as order_item_id, oi.product_id, oi.quantity, oi.notes, oi.metadata,
               coalesce(nullif(oi.name,''), p.name) as product_name, p.category
        from public.order_items oi
        join public.products p on p.id = oi.product_id and p.tenant_id = oi.tenant_id and p.branch_id = oi.branch_id
        where oi.tenant_id = p_tenant_id and oi.branch_id = p_branch_id and oi.order_id = p_order_id
          and (p_order_item_ids is null or oi.id = any(p_order_item_ids))
      ), candidates as (
        select bi.*, r.zone_id,
               case when r.product_id = bi.product_id then 1 when r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category) then 2 else 3 end as precedence,
               r.priority, r.created_at, r.id as route_id
        from base_items bi
        join public.kitchen_routing_rules r on r.tenant_id = p_tenant_id and r.branch_id = p_branch_id and r.is_active = true
         and (r.product_id = bi.product_id or (r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category)) or (r.product_id is null and r.category_name is null))
      ), ranked as (
        select c.*, row_number() over (partition by c.order_item_id order by c.precedence, c.priority, c.created_at, c.route_id) as route_rank
        from candidates c
      )
      select p_tenant_id, p_branch_id, v_ticket_id, r.order_item_id, r.product_id,
             p_action, r.product_name, r.category,
             case
               when p_action = 'add' then greatest(coalesce(nullif(r.metadata->>'kitchen_delta_quantity','')::numeric, r.quantity), 0)
               when p_action = 'cancel' then greatest(coalesce(nullif(r.metadata->>'kitchen_delta_quantity','')::numeric, nullif(r.metadata->>'cancelled_quantity','')::numeric, r.quantity), 0)
               else r.quantity
             end,
             r.notes,
             jsonb_build_object('source','app.enqueue_kitchen_order','round_no',v_round_no)
      from ranked r
      where r.zone_id = v_zone_id and r.route_rank = 1
      on conflict on constraint kitchen_ticket_items_kitchen_ticket_id_order_item_id_action_key do nothing;
    end if;

    if v_ticket_id is not null then
      kitchen_ticket_id := v_ticket_id;
      zone_id := v_zone_id;
      print_job_id := null;
      queue_no := v_order_queue_no;
      round_no := v_round_no;
      return next;
    end if;
  end loop;
end;
$function$
$expected$ then
    raise exception 'POS118_KITCHEN_FUNCTION_DRIFT';
 end if;
end;
$guard$;
CREATE OR REPLACE FUNCTION app.enqueue_kitchen_order(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_event_key text, p_action text DEFAULT 'new'::text, p_order_item_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(kitchen_ticket_id uuid, zone_id uuid, print_job_id uuid, queue_no integer, round_no integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_order public.orders%rowtype;
  v_zone_id uuid;
  v_ticket_id uuid;
  v_order_queue_no integer;
  v_round_no integer;
  v_zone_max_round integer;
begin
  if p_event_key is null or btrim(p_event_key) = '' then raise exception 'KITCHEN_EVENT_KEY_REQUIRED'; end if;
  if p_action not in ('new','add','cancel','reprint') then raise exception 'KITCHEN_ACTION_INVALID'; end if;

  select * into v_order
  from public.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id and o.branch_id = p_branch_id;
  if not found then raise exception 'KITCHEN_ORDER_NOT_FOUND'; end if;
  -- POS-118 only, independent of printer readiness. The order must belong to a
  -- POS-118 shift and be a cashier dine-in/takeaway order. Never suppress an
  -- existing kitchen ticket's add/cancel/reprint lifecycle.
  IF p_tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid AND p_branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid THEN
    IF v_order.order_type::text IN ('dine_in','takeaway')
      AND v_order.channel IS DISTINCT FROM 'table_qr'
      AND EXISTS (SELECT 1 FROM public.pos118_custom_food_policy p
                  WHERE p.tenant_id=p_tenant_id AND p.branch_id=p_branch_id
                    AND p.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid AND p.enabled)
      AND EXISTS (SELECT 1 FROM public.pos118_food_order_origin x WHERE x.order_id=v_order.id
                  AND x.tenant_id=p_tenant_id AND x.branch_id=p_branch_id AND x.shift_id=v_order.shift_id)
      AND EXISTS (SELECT 1 FROM public.shifts s WHERE s.id=v_order.shift_id
                  AND s.tenant_id=p_tenant_id AND s.branch_id=p_branch_id AND s.device_code='POS-118')
      AND NOT EXISTS (SELECT 1 FROM public.kitchen_tickets k WHERE k.tenant_id=p_tenant_id
                      AND k.branch_id=p_branch_id AND k.order_id=p_order_id) THEN
      RETURN;
    END IF;
  END IF;

  select kt.queue_no into v_order_queue_no
  from public.kitchen_tickets kt
  where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.order_id = p_order_id and kt.queue_no is not null
  order by kt.created_at, kt.id
  limit 1;

  for v_zone_id in
    with base_items as (
      select oi.id as order_item_id, oi.product_id, p.category
      from public.order_items oi
      join public.products p on p.id = oi.product_id and p.tenant_id = oi.tenant_id and p.branch_id = oi.branch_id
      where oi.tenant_id = p_tenant_id and oi.branch_id = p_branch_id and oi.order_id = p_order_id
        and (p_order_item_ids is null or oi.id = any(p_order_item_ids))
    ), candidates as (
      select bi.order_item_id, r.zone_id,
             case when r.product_id = bi.product_id then 1 when r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category) then 2 else 3 end as precedence,
             r.priority, r.created_at, r.id as route_id
      from base_items bi
      join public.kitchen_routing_rules r on r.tenant_id = p_tenant_id and r.branch_id = p_branch_id and r.is_active = true
       and (r.product_id = bi.product_id or (r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category)) or (r.product_id is null and r.category_name is null))
      join public.kitchen_zones z on z.id = r.zone_id and z.tenant_id = r.tenant_id and z.branch_id = r.branch_id and z.is_active = true
    ), ranked as (
      select c.*, row_number() over (partition by c.order_item_id order by c.precedence, c.priority, c.created_at, c.route_id) as route_rank
      from candidates c
    )
    select distinct r.zone_id from ranked r where r.route_rank = 1
  loop
    perform pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || ':' || p_branch_id::text || ':' || p_order_id::text || ':' || v_zone_id::text, 0));
    v_ticket_id := null;
    v_round_no := null;

    select kt.id, kt.round_no into v_ticket_id, v_round_no
    from public.kitchen_tickets kt
    where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.event_key = p_event_key and kt.zone_id = v_zone_id;

    if v_ticket_id is null and p_action = 'reprint' then
      select kt.id, kt.round_no into v_ticket_id, v_round_no
      from public.kitchen_tickets kt
      where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.order_id = p_order_id and kt.zone_id = v_zone_id
      order by kt.round_no desc, kt.created_at desc
      limit 1;
    end if;

    if v_ticket_id is null and p_action <> 'reprint' then
      select max(kt.round_no) into v_zone_max_round
      from public.kitchen_tickets kt
      where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.order_id = p_order_id and kt.zone_id = v_zone_id;

      if p_action = 'add' then
        v_round_no := coalesce(v_zone_max_round, 0) + 1;
      elsif p_action = 'cancel' then
        v_round_no := greatest(1, coalesce(v_zone_max_round, 1));
      else
        v_round_no := case when v_zone_max_round is null then 1 else v_zone_max_round + 1 end;
      end if;

      insert into public.kitchen_tickets as inserted_ticket(
        tenant_id, branch_id, order_id, zone_id, event_key, event_type, status,
        queue_no, round_no, order_no, order_type, table_id, customer_name,
        order_notes, metadata
      )
      values (
        p_tenant_id, p_branch_id, p_order_id, v_zone_id, p_event_key, p_action,
        'queued', v_order_queue_no, v_round_no, v_order.order_no,
        v_order.order_type::text, v_order.table_id, v_order.customer_name,
        v_order.notes,
        jsonb_build_object('source','app.enqueue_kitchen_order','queue_source','trg_kitchen_ticket_queue_no')
      )
      on conflict on constraint kitchen_tickets_tenant_id_branch_id_event_key_zone_id_key do nothing
      returning inserted_ticket.id, inserted_ticket.queue_no, inserted_ticket.round_no
      into v_ticket_id, v_order_queue_no, v_round_no;

      if v_ticket_id is null then
        select kt.id, kt.queue_no, kt.round_no into v_ticket_id, v_order_queue_no, v_round_no
        from public.kitchen_tickets kt
        where kt.tenant_id = p_tenant_id and kt.branch_id = p_branch_id and kt.event_key = p_event_key and kt.zone_id = v_zone_id;
      end if;

      insert into public.kitchen_ticket_items(
        tenant_id, branch_id, kitchen_ticket_id, order_item_id, product_id,
        action, product_name, category_name, quantity, notes, metadata
      )
      with base_items as (
        select oi.id as order_item_id, oi.product_id, oi.quantity, oi.notes, oi.metadata,
               coalesce(nullif(oi.name,''), p.name) as product_name, p.category
        from public.order_items oi
        join public.products p on p.id = oi.product_id and p.tenant_id = oi.tenant_id and p.branch_id = oi.branch_id
        where oi.tenant_id = p_tenant_id and oi.branch_id = p_branch_id and oi.order_id = p_order_id
          and (p_order_item_ids is null or oi.id = any(p_order_item_ids))
      ), candidates as (
        select bi.*, r.zone_id,
               case when r.product_id = bi.product_id then 1 when r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category) then 2 else 3 end as precedence,
               r.priority, r.created_at, r.id as route_id
        from base_items bi
        join public.kitchen_routing_rules r on r.tenant_id = p_tenant_id and r.branch_id = p_branch_id and r.is_active = true
         and (r.product_id = bi.product_id or (r.product_id is null and r.category_name is not null and lower(r.category_name) = lower(bi.category)) or (r.product_id is null and r.category_name is null))
      ), ranked as (
        select c.*, row_number() over (partition by c.order_item_id order by c.precedence, c.priority, c.created_at, c.route_id) as route_rank
        from candidates c
      )
      select p_tenant_id, p_branch_id, v_ticket_id, r.order_item_id, r.product_id,
             p_action, r.product_name, r.category,
             case
               when p_action = 'add' then greatest(coalesce(nullif(r.metadata->>'kitchen_delta_quantity','')::numeric, r.quantity), 0)
               when p_action = 'cancel' then greatest(coalesce(nullif(r.metadata->>'kitchen_delta_quantity','')::numeric, nullif(r.metadata->>'cancelled_quantity','')::numeric, r.quantity), 0)
               else r.quantity
             end,
             r.notes,
             jsonb_build_object('source','app.enqueue_kitchen_order','round_no',v_round_no)
      from ranked r
      where r.zone_id = v_zone_id and r.route_rank = 1
      on conflict on constraint kitchen_ticket_items_kitchen_ticket_id_order_item_id_action_key do nothing;
    end if;

    if v_ticket_id is not null then
      kitchen_ticket_id := v_ticket_id;
      zone_id := v_zone_id;
      print_job_id := null;
      queue_no := v_order_queue_no;
      round_no := v_round_no;
      return next;
    end if;
  end loop;
end;
$function$;


-- POS-118 only. This server-controlled helper needs SECURITY DEFINER because
-- rates are intentionally not exposed to browser roles, but the existing
-- order-item trigger can also run under a branch-authorized authenticated role.
-- It returns only the validated surcharge for the caller's own scoped order.
create function app.pos118_catalog_surcharge_for_order(p_tenant uuid,p_branch uuid,p_order uuid,p_product uuid,p_notes text)
returns numeric language plpgsql security definer
set search_path to 'pg_catalog','public','app' as $price_scope$
declare
  v_line text; v_part text; v_match text[]; v_name text;
  v_qty integer; v_free integer:=1; v_extra integer;
  v_seen text[]:=array[]::text[]; v_count integer; v_price integer;
  v_total bigint:=0; v_role text:=current_setting('role',true);
begin
  if p_tenant is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid or p_branch is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
    return null;
  end if;
  if v_role is distinct from 'service_role' and v_role is distinct from 'postgres' and v_role is distinct from 'none'
    and not coalesce(app.has_branch_access(p_tenant,p_branch),false) then
    raise exception 'POS118_PRICE_SCOPE_FORBIDDEN' using errcode='42501';
  end if;
  if not exists(
    select 1 from public.orders o join public.shifts s
      on s.id=o.shift_id and s.tenant_id=o.tenant_id and s.branch_id=o.branch_id
    join public.pos118_food_order_origin x on x.order_id=o.id and x.tenant_id=o.tenant_id and x.branch_id=o.branch_id and x.shift_id=o.shift_id
    join public.pos118_custom_food_policy p
      on p.tenant_id=o.tenant_id and p.branch_id=o.branch_id
        and p.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and p.enabled
    where o.id=p_order and o.tenant_id=p_tenant and o.branch_id=p_branch
      and o.order_type::text in ('dine_in','takeaway') and o.channel is distinct from 'table_qr'
      and s.device_code='POS-118'
  ) then return null; end if;
  if not exists(select 1 from public.products p where p.id=p_product and p.tenant_id=p_tenant and p.branch_id=p_branch and p.is_active) then
    raise exception 'POS118_PRODUCT_SCOPE_INVALID';
  end if;
  if exists(select 1 from public.recipes r left join public.ingredients i
      on i.id=r.ingredient_id and i.tenant_id=r.tenant_id and i.branch_id=r.branch_id
    where r.tenant_id=p_tenant and r.branch_id=p_branch and r.product_id=p_product and i.id is null) then
    raise exception 'POS118_RECIPE_SCOPE_INVALID';
  end if;
  if not exists(select 1 from public.recipes r join public.ingredients i
      on i.id=r.ingredient_id and i.tenant_id=r.tenant_id and i.branch_id=r.branch_id
    where r.tenant_id=p_tenant and r.branch_id=p_branch and r.product_id=p_product and left(i.name,6)<>'STOCK:') then
    return 0;
  end if;
  if length(coalesce(p_notes,''))>8192 then raise exception 'POS118_SELECTION_TOO_LONG'; end if;
  for v_line in select btrim(x) from regexp_split_to_table(regexp_replace(coalesce(p_notes,''), E'\\r\\n?', E'\\n','g'), E'\\n') x loop
    if v_line='' or left(v_line,length('[[CPIPOS_ITEM_DETAIL]]:'))='[[CPIPOS_ITEM_DETAIL]]:' then continue; end if;
    for v_part in select btrim(x) from regexp_split_to_table(v_line,',') x loop
      if v_part='' then continue; end if;
      v_match:=regexp_match(v_part,'^(.*?)[[:space:]]+[xX×][[:space:]]*([0-9]+)$');
      v_name:=btrim(coalesce(v_match[1],v_part));
      if length(coalesce(v_match[2],'1'))>10 then raise exception 'POS118_SELECTION_INVALID'; end if;
      if coalesce(v_match[2],'1')::numeric not between 1 and 99 then raise exception 'POS118_SELECTION_INVALID'; end if;
      v_qty:=coalesce(v_match[2],'1')::integer;
      if lower(v_name)=any(v_seen) or cardinality(v_seen)>=96 then raise exception 'POS118_SELECTION_INVALID'; end if;
      v_seen:=array_append(v_seen,lower(v_name));
      select count(*),min(ip.price_satang) into v_count,v_price
      from public.recipes r join public.ingredients i
        on i.id=r.ingredient_id and i.tenant_id=r.tenant_id and i.branch_id=r.branch_id
      left join public.pos118_custom_ingredient_prices ip
        on ip.ingredient_id=i.id and ip.tenant_id=i.tenant_id and ip.branch_id=i.branch_id
      where r.tenant_id=p_tenant and r.branch_id=p_branch and r.product_id=p_product
        and left(i.name,6)<>'STOCK:' and lower(btrim(i.name))=lower(v_name);
      if v_count<>1 then raise exception 'POS118_SELECTION_INVALID'; end if;
      v_extra:=v_qty-least(v_free,v_qty);
      v_free:=v_free-least(v_free,v_qty);
      if v_extra>0 then
        if v_price is null or v_price<0 then raise exception 'POS118_INGREDIENT_RATE_MISSING'; end if;
        v_total:=v_total+v_extra::bigint*v_price;
      end if;
    end loop;
  end loop;
  return v_total::numeric/100;
end;
$price_scope$;
revoke all on function app.pos118_catalog_surcharge_for_order(uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function app.pos118_catalog_surcharge_for_order(uuid,uuid,uuid,uuid,text) to authenticated,service_role;

-- Refuse to replace a changed shared catalog guard.
do $price_guard$
begin
 if pg_get_functiondef('app.enforce_non_delivery_catalog_unit_price()'::regprocedure) <> $price_expected$CREATE OR REPLACE FUNCTION app.enforce_non_delivery_catalog_unit_price()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_order_type public.order_type;
  v_catalog_price numeric;
  v_product_metadata jsonb;
  v_special_price numeric;
  v_native jsonb;
  v_selected jsonb;
  v_selected_count int;
  v_recognized_count int;
  v_delta numeric;
  v_expected numeric;
  v_kind text;
  v_group record;
  v_group_count int;
begin
  if new.quantity is null or new.quantity < 0 then
    raise exception 'INVALID_ITEM_QTY';
  end if;

  if new.quantity = 0 then
    if tg_op <> 'UPDATE' then
      raise exception 'INVALID_ITEM_QTY';
    end if;

    if old.quantity is null
      or old.quantity <= 0
      or coalesce(new.metadata->>'bill_line_state', '') <> 'cancelled'
      or new.tenant_id is distinct from old.tenant_id
      or new.branch_id is distinct from old.branch_id
      or new.order_id is distinct from old.order_id
      or new.product_id is distinct from old.product_id
      or new.unit_price is distinct from old.unit_price
    then
      raise exception 'INVALID_ITEM_QTY';
    end if;

    new.line_total := 0;
    return new;
  end if;

  select o.order_type
    into v_order_type
  from public.orders o
  where o.id = new.order_id
    and o.tenant_id = new.tenant_id
    and o.branch_id = new.branch_id;

  if not found then
    raise exception 'ORDER_NOT_FOUND_FOR_ITEM';
  end if;

  select p.price, p.metadata
    into v_catalog_price, v_product_metadata
  from public.products p
  where p.id = new.product_id
    and p.tenant_id = new.tenant_id
    and p.branch_id = new.branch_id
    and p.is_active = true;

  if not found then
    raise exception 'PRODUCT_NOT_FOUND:%', new.product_id;
  end if;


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

  if v_order_type <> 'delivery_manual'::public.order_type then
    v_special_price := case
      when jsonb_typeof(v_product_metadata->'special_price')='number'
        and (v_product_metadata->>'special_price')::numeric >= 0
      then round((v_product_metadata->>'special_price')::numeric, 2)
      else null
    end;
    v_native := coalesce(new.metadata,'{}'::jsonb)->'native_selection';
    if v_native is not null then
      if jsonb_typeof(v_native) <> 'object'
        or coalesce(v_native->>'price_kind','') not in ('regular','special')
        or jsonb_typeof(v_native->'modifier_option_ids') <> 'array'
        or jsonb_typeof(v_native->'cart_line_id') <> 'string'
        or length(coalesce(v_native->>'cart_line_id','')) not between 3 and 150
      then
        raise exception 'INVALID_NATIVE_SELECTION';
      end if;
      v_kind := v_native->>'price_kind';
      v_selected := v_native->'modifier_option_ids';
      v_selected_count := jsonb_array_length(v_selected);
      if v_selected_count > 24 or exists(
        select 1 from jsonb_array_elements_text(v_selected) selected(id)
        where selected.id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ) then
        raise exception 'INVALID_NATIVE_MODIFIER_IDS';
      end if;
      select count(*), coalesce(sum(mo.price_delta),0)
        into v_recognized_count, v_delta
      from jsonb_array_elements_text(v_selected) selected(id)
      join public.product_modifier_options mo on mo.id=selected.id::uuid
        and mo.tenant_id=new.tenant_id and mo.branch_id=new.branch_id and mo.is_active
      join public.product_modifier_groups mg on mg.id=mo.group_id
        and mg.tenant_id=new.tenant_id and mg.branch_id=new.branch_id
        and mg.product_id=new.product_id and mg.is_active;
      if v_recognized_count <> v_selected_count
        or v_selected_count <> (
          select count(distinct picked.id) from jsonb_array_elements_text(v_selected) picked(id)
        )
      then
        raise exception 'INVALID_NATIVE_MODIFIER_IDS';
      end if;
      for v_group in
        select id, selection_type, is_required, min_select, max_select
        from public.product_modifier_groups
        where tenant_id=new.tenant_id and branch_id=new.branch_id
          and product_id=new.product_id and is_active
      loop
        select count(*) into v_group_count
        from jsonb_array_elements_text(v_selected) selected(id)
        join public.product_modifier_options mo on mo.id=selected.id::uuid
          and mo.group_id=v_group.id and mo.is_active
          and mo.tenant_id=new.tenant_id and mo.branch_id=new.branch_id;
        if (v_group.is_required and v_group_count = 0)
          or (v_group_count > 0 and v_group_count <
              case when v_group.is_required then greatest(1,v_group.min_select)
                   else v_group.min_select end)
          or v_group_count > v_group.max_select
          or (v_group.selection_type='single' and v_group_count>1)
        then
          raise exception 'INVALID_NATIVE_MODIFIER_GROUP:%',v_group.id;
        end if;
      end loop;
      if v_kind='special' and v_special_price is null then
        raise exception 'SPECIAL_PRICE_NOT_CONFIGURED';
      end if;
      v_expected := round((
        case when v_kind='special' then v_special_price else v_catalog_price end
      ) + v_delta, 2);
      if v_expected is null or v_expected < 0
        or new.unit_price is null
        or abs(round(new.unit_price::numeric,2)-v_expected) > 0.009
      then
        raise exception 'UNTRUSTED_NATIVE_MODIFIER_PRICE:%',new.product_id;
      end if;
      new.unit_price := v_expected;
    else
      -- Existing Web/tablet sales use regular or exact configured special price.
      if new.unit_price is null or (
        abs(round(new.unit_price::numeric,2)-round(v_catalog_price::numeric,2)) > 0.01
        and (v_special_price is null or
          abs(round(new.unit_price::numeric,2)-v_special_price) > 0.01)
      ) then
        raise exception 'UNTRUSTED_UNIT_PRICE:%', new.product_id;
      end if;
      new.unit_price := round(new.unit_price::numeric,2);
    end if;
    new.line_total := round(new.unit_price * new.quantity, 2);
  else
    if new.unit_price is null or new.unit_price < 0 then
      raise exception 'INVALID_ITEM_UNIT_PRICE';
    end if;
    new.unit_price := round(new.unit_price::numeric, 2);
    new.line_total := round(new.unit_price * new.quantity, 2);
  end if;

  return new;
end;
$function$
$price_expected$ then
   raise exception 'POS118_CATALOG_PRICE_FUNCTION_DRIFT';
 end if;
end;
$price_guard$;
CREATE OR REPLACE FUNCTION app.enforce_non_delivery_catalog_unit_price()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_order_type public.order_type;
  v_catalog_price numeric;
  v_product_metadata jsonb;
  v_special_price numeric;
  v_native jsonb;
  v_selected jsonb;
  v_selected_count int;
  v_recognized_count int;
  v_delta numeric;
  v_expected numeric;
  v_kind text;
  v_group record;
  v_group_count int;
  v_pos118_extra numeric;
begin
  if new.quantity is null or new.quantity < 0 then
    raise exception 'INVALID_ITEM_QTY';
  end if;

  if new.quantity = 0 then
    if tg_op <> 'UPDATE' then
      raise exception 'INVALID_ITEM_QTY';
    end if;

    if old.quantity is null
      or old.quantity <= 0
      or coalesce(new.metadata->>'bill_line_state', '') <> 'cancelled'
      or new.tenant_id is distinct from old.tenant_id
      or new.branch_id is distinct from old.branch_id
      or new.order_id is distinct from old.order_id
      or new.product_id is distinct from old.product_id
      or new.unit_price is distinct from old.unit_price
    then
      raise exception 'INVALID_ITEM_QTY';
    end if;

    new.line_total := 0;
    return new;
  end if;

  select o.order_type
    into v_order_type
  from public.orders o
  where o.id = new.order_id
    and o.tenant_id = new.tenant_id
    and o.branch_id = new.branch_id;

  if not found then
    raise exception 'ORDER_NOT_FOUND_FOR_ITEM';
  end if;

  select p.price, p.metadata
    into v_catalog_price, v_product_metadata
  from public.products p
  where p.id = new.product_id
    and p.tenant_id = new.tenant_id
    and p.branch_id = new.branch_id
    and p.is_active = true;

  if not found then
    raise exception 'PRODUCT_NOT_FOUND:%', new.product_id;
  end if;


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

  if v_order_type <> 'delivery_manual'::public.order_type then
    v_special_price := case
      when jsonb_typeof(v_product_metadata->'special_price')='number'
        and (v_product_metadata->>'special_price')::numeric >= 0
      then round((v_product_metadata->>'special_price')::numeric, 2)
      else null
    end;
    v_native := coalesce(new.metadata,'{}'::jsonb)->'native_selection';
    -- The exact POS-118 branch is additionally checked against the private policy,
    -- current shift/device, linked ingredient configuration and canonical notes.
    if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
      v_pos118_extra:=app.pos118_catalog_surcharge_for_order(new.tenant_id,new.branch_id,new.order_id,new.product_id,new.notes);
    end if;
    if v_pos118_extra is not null then
      if v_native is not null or new.unit_price is null then raise exception 'POS118_SELECTION_INVALID'; end if;
      v_expected:=round(v_catalog_price+v_pos118_extra,2);
      if round(new.unit_price::numeric,2)=v_expected then
        new.unit_price:=v_expected;
      elsif v_special_price is not null and round(new.unit_price::numeric,2)=round(v_special_price+v_pos118_extra,2) then
        new.unit_price:=round(v_special_price+v_pos118_extra,2);
      else raise exception 'UNTRUSTED_POS118_INGREDIENT_PRICE:%',new.product_id;
      end if;
    elsif v_native is not null then
      if jsonb_typeof(v_native) <> 'object'
        or coalesce(v_native->>'price_kind','') not in ('regular','special')
        or jsonb_typeof(v_native->'modifier_option_ids') <> 'array'
        or jsonb_typeof(v_native->'cart_line_id') <> 'string'
        or length(coalesce(v_native->>'cart_line_id','')) not between 3 and 150
      then
        raise exception 'INVALID_NATIVE_SELECTION';
      end if;
      v_kind := v_native->>'price_kind';
      v_selected := v_native->'modifier_option_ids';
      v_selected_count := jsonb_array_length(v_selected);
      if v_selected_count > 24 or exists(
        select 1 from jsonb_array_elements_text(v_selected) selected(id)
        where selected.id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ) then
        raise exception 'INVALID_NATIVE_MODIFIER_IDS';
      end if;
      select count(*), coalesce(sum(mo.price_delta),0)
        into v_recognized_count, v_delta
      from jsonb_array_elements_text(v_selected) selected(id)
      join public.product_modifier_options mo on mo.id=selected.id::uuid
        and mo.tenant_id=new.tenant_id and mo.branch_id=new.branch_id and mo.is_active
      join public.product_modifier_groups mg on mg.id=mo.group_id
        and mg.tenant_id=new.tenant_id and mg.branch_id=new.branch_id
        and mg.product_id=new.product_id and mg.is_active;
      if v_recognized_count <> v_selected_count
        or v_selected_count <> (
          select count(distinct picked.id) from jsonb_array_elements_text(v_selected) picked(id)
        )
      then
        raise exception 'INVALID_NATIVE_MODIFIER_IDS';
      end if;
      for v_group in
        select id, selection_type, is_required, min_select, max_select
        from public.product_modifier_groups
        where tenant_id=new.tenant_id and branch_id=new.branch_id
          and product_id=new.product_id and is_active
      loop
        select count(*) into v_group_count
        from jsonb_array_elements_text(v_selected) selected(id)
        join public.product_modifier_options mo on mo.id=selected.id::uuid
          and mo.group_id=v_group.id and mo.is_active
          and mo.tenant_id=new.tenant_id and mo.branch_id=new.branch_id;
        if (v_group.is_required and v_group_count = 0)
          or (v_group_count > 0 and v_group_count <
              case when v_group.is_required then greatest(1,v_group.min_select)
                   else v_group.min_select end)
          or v_group_count > v_group.max_select
          or (v_group.selection_type='single' and v_group_count>1)
        then
          raise exception 'INVALID_NATIVE_MODIFIER_GROUP:%',v_group.id;
        end if;
      end loop;
      if v_kind='special' and v_special_price is null then
        raise exception 'SPECIAL_PRICE_NOT_CONFIGURED';
      end if;
      v_expected := round((
        case when v_kind='special' then v_special_price else v_catalog_price end
      ) + v_delta, 2);
      if v_expected is null or v_expected < 0
        or new.unit_price is null
        or abs(round(new.unit_price::numeric,2)-v_expected) > 0.009
      then
        raise exception 'UNTRUSTED_NATIVE_MODIFIER_PRICE:%',new.product_id;
      end if;
      new.unit_price := v_expected;
    else
      -- Existing Web/tablet sales use regular or exact configured special price.
      if new.unit_price is null or (
        abs(round(new.unit_price::numeric,2)-round(v_catalog_price::numeric,2)) > 0.01
        and (v_special_price is null or
          abs(round(new.unit_price::numeric,2)-v_special_price) > 0.01)
      ) then
        raise exception 'UNTRUSTED_UNIT_PRICE:%', new.product_id;
      end if;
      new.unit_price := round(new.unit_price::numeric,2);
    end if;
    new.line_total := round(new.unit_price * new.quantity, 2);
  else
    if new.unit_price is null or new.unit_price < 0 then
      raise exception 'INVALID_ITEM_UNIT_PRICE';
    end if;
    new.unit_price := round(new.unit_price::numeric, 2);
    new.line_total := round(new.unit_price * new.quantity, 2);
  end if;

  return new;
end;
$function$
;

-- The existing price trigger does not fire on notes/metadata-only updates.
-- A second trigger is scoped to this one branch and leaves dormant/QR/legacy
-- rows unchanged. No browser receives rate-table write or select privileges.
create function app.validate_pos118_catalog_notes_update() returns trigger
language plpgsql set search_path to 'pg_catalog','public','app' as $price_notes$
declare
 v_extra numeric; v_base numeric; v_special numeric; v_metadata jsonb;
begin
 if ((old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid) is distinct from (new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid)) then
   raise exception 'POS118_ORDER_ITEM_SCOPE_CHANGE';
 end if;
 if new.quantity is null or new.quantity<=0 then return new; end if;
 v_extra:=app.pos118_catalog_surcharge_for_order(new.tenant_id,new.branch_id,new.order_id,new.product_id,new.notes);
 if v_extra is null then return new; end if;
 select p.price,p.metadata into v_base,v_metadata from public.products p
 where p.id=new.product_id and p.tenant_id=new.tenant_id and p.branch_id=new.branch_id and p.is_active;
 if not found then raise exception 'POS118_PRODUCT_SCOPE_INVALID'; end if;
 v_special:=case when jsonb_typeof(v_metadata->'special_price')='number' and (v_metadata->>'special_price')::numeric>=0
   then round((v_metadata->>'special_price')::numeric,2) else null end;
 if new.metadata->'native_selection' is not null or new.unit_price is null or
   (round(new.unit_price::numeric,2)<>round(v_base+v_extra,2) and
    (v_special is null or round(new.unit_price::numeric,2)<>round(v_special+v_extra,2))) then
   raise exception 'UNTRUSTED_POS118_INGREDIENT_PRICE:%',new.product_id;
 end if;
 return new;
end;
$price_notes$;
revoke all on function app.validate_pos118_catalog_notes_update() from public,anon,authenticated,service_role;
create trigger pos118_catalog_notes_price_guard
 before update of notes,metadata,tenant_id,branch_id on public.order_items
 for each row when ((old.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and old.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid) or (new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid))
 execute function app.validate_pos118_catalog_notes_update();

-- Reconcile existing cancellation with the new edit ledger, without changing other scopes.
DO $void_guard$
BEGIN
  IF pg_get_functiondef('app.void_order_and_restore_stock_tx(uuid,uuid,uuid,uuid,text,boolean)'::regprocedure) IS DISTINCT FROM $void_expected$CREATE OR REPLACE FUNCTION app.void_order_and_restore_stock_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_actor_user_id uuid, p_reason text DEFAULT 'Cancelled POS bill'::text, p_mark_deleted boolean DEFAULT false)
 RETURNS TABLE(order_id uuid, already_cancelled boolean, restored_ingredient_count integer, restored_quantity numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_request_id text;
  v_restored_count integer := 0;
  v_restored_quantity numeric := 0;
  v_metadata jsonb;
  v_now timestamptz := now();
  rec record;
BEGIN
  SELECT o.* INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.tenant_id = p_tenant_id
     AND o.branch_id = p_branch_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND:%', p_order_id;
  END IF;

  already_cancelled := (v_order.status = 'cancelled');

  FOR rec IN
    SELECT sm.ingredient_id,
           round(sum(-sm.quantity_delta), 0)::numeric AS restore_qty
      FROM public.stock_movements sm
     WHERE sm.tenant_id = p_tenant_id
       AND sm.branch_id = p_branch_id
       AND sm.ref_table = 'orders'
       AND sm.ref_id = p_order_id
       AND sm.movement_type = 'sale_deduction'
       AND sm.quantity_delta < 0
     GROUP BY sm.ingredient_id
    HAVING sum(-sm.quantity_delta) > 0
  LOOP
    v_request_id := 'void_restore:' || p_order_id::text || ':' || rec.ingredient_id::text;

    IF NOT EXISTS (
      SELECT 1 FROM public.stock_movements sm
       WHERE sm.tenant_id = p_tenant_id
         AND sm.branch_id = p_branch_id
         AND sm.request_id = v_request_id
    ) THEN
      UPDATE public.ingredients i
         SET quantity_on_hand = round(i.quantity_on_hand + rec.restore_qty, 0),
             updated_at = v_now
       WHERE i.id = rec.ingredient_id
         AND i.tenant_id = p_tenant_id
         AND i.branch_id = p_branch_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'INGREDIENT_NOT_FOUND:%', rec.ingredient_id;
      END IF;

      INSERT INTO public.stock_movements (
        tenant_id, branch_id, ingredient_id, movement_type, quantity_delta,
        reason, ref_table, ref_id, created_by, request_id
      ) VALUES (
        p_tenant_id, p_branch_id, rec.ingredient_id, 'sale_void_restore',
        rec.restore_qty,
        coalesce(nullif(trim(p_reason), ''), 'Cancelled POS bill') || ' - stock return',
        'orders', p_order_id, p_actor_user_id, v_request_id
      );

      v_restored_count := v_restored_count + 1;
      v_restored_quantity := v_restored_quantity + rec.restore_qty;
    END IF;
  END LOOP;

  DELETE FROM public.payments p
   WHERE p.tenant_id = p_tenant_id
     AND p.branch_id = p_branch_id
     AND p.order_id = p_order_id;

  v_metadata := coalesce(v_order.metadata, '{}'::jsonb)
    || jsonb_build_object(
      'stock_restored_at', v_now,
      'stock_restored_by', p_actor_user_id,
      'stock_restore_version', 2
    );

  IF p_mark_deleted THEN
    v_metadata := v_metadata || jsonb_build_object(
      'sales_list_deleted', true,
      'sales_list_deleted_at', v_now,
      'sales_list_deleted_by', p_actor_user_id
    );
  END IF;

  UPDATE public.orders
     SET status = 'cancelled',
         cancelled_by = coalesce(cancelled_by, p_actor_user_id),
         cancelled_reason = coalesce(nullif(trim(p_reason), ''), cancelled_reason, 'Cancelled POS bill'),
         payment_completed_at = NULL,
         payment_completed_by = NULL,
         cash_received = NULL,
         change_amount = NULL,
         paid_total = 0,
         metadata = v_metadata,
         updated_at = v_now
   WHERE id = p_order_id
     AND tenant_id = p_tenant_id
     AND branch_id = p_branch_id;

  order_id := p_order_id;
  restored_ingredient_count := v_restored_count;
  restored_quantity := v_restored_quantity;
  RETURN NEXT;
END;
$function$
$void_expected$ THEN
    RAISE EXCEPTION 'POS118_VOID_STOCK_FUNCTION_DRIFT';
  END IF;
END;
$void_guard$;
CREATE OR REPLACE FUNCTION app.void_order_and_restore_stock_tx(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_actor_user_id uuid, p_reason text DEFAULT 'Cancelled POS bill'::text, p_mark_deleted boolean DEFAULT false)
 RETURNS TABLE(order_id uuid, already_cancelled boolean, restored_ingredient_count integer, restored_quantity numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_request_id text;
  v_restored_count integer := 0;
  v_restored_quantity numeric := 0;
  v_metadata jsonb;
  v_now timestamptz := now();
  rec record;
  v_pos118_origin boolean := false;
BEGIN
  SELECT o.* INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.tenant_id = p_tenant_id
     AND o.branch_id = p_branch_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND:%', p_order_id;
  END IF;

  already_cancelled := (v_order.status = 'cancelled');
  -- Only immutable POS-118-origin bills have edit-restoration ledger entries.
  -- Keep existing restore calculation byte-for-byte in effect for other orders.
  IF p_tenant_id = '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
     AND p_branch_id = '98845064-c288-42ad-bf7c-80185e40c90b'::uuid THEN
    SELECT EXISTS (
      SELECT 1 FROM public.pos118_food_order_origin x
      WHERE x.order_id = p_order_id AND x.tenant_id = p_tenant_id AND x.branch_id = p_branch_id
        AND x.device_id = '03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid
    ) INTO v_pos118_origin;
  END IF;

  FOR rec IN
    SELECT sm.ingredient_id,
           round(sum(-sm.quantity_delta), 0)::numeric AS restore_qty
      FROM public.stock_movements sm
     WHERE sm.tenant_id = p_tenant_id
       AND sm.branch_id = p_branch_id
       AND sm.ref_table = 'orders'
       AND sm.ref_id = p_order_id
       AND ((sm.movement_type = 'sale_deduction' AND sm.quantity_delta < 0)
            OR (v_pos118_origin AND sm.movement_type = 'sale_void_restore' AND sm.quantity_delta > 0))
     GROUP BY sm.ingredient_id
    HAVING sum(-sm.quantity_delta) > 0
  LOOP
    v_request_id := 'void_restore:' || p_order_id::text || ':' || rec.ingredient_id::text;

    IF NOT EXISTS (
      SELECT 1 FROM public.stock_movements sm
       WHERE sm.tenant_id = p_tenant_id
         AND sm.branch_id = p_branch_id
         AND sm.request_id = v_request_id
    ) THEN
      UPDATE public.ingredients i
         SET quantity_on_hand = round(i.quantity_on_hand + rec.restore_qty, 0),
             updated_at = v_now
       WHERE i.id = rec.ingredient_id
         AND i.tenant_id = p_tenant_id
         AND i.branch_id = p_branch_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'INGREDIENT_NOT_FOUND:%', rec.ingredient_id;
      END IF;

      INSERT INTO public.stock_movements (
        tenant_id, branch_id, ingredient_id, movement_type, quantity_delta,
        reason, ref_table, ref_id, created_by, request_id
      ) VALUES (
        p_tenant_id, p_branch_id, rec.ingredient_id, 'sale_void_restore',
        rec.restore_qty,
        coalesce(nullif(trim(p_reason), ''), 'Cancelled POS bill') || ' - stock return',
        'orders', p_order_id, p_actor_user_id, v_request_id
      );

      v_restored_count := v_restored_count + 1;
      v_restored_quantity := v_restored_quantity + rec.restore_qty;
    END IF;
  END LOOP;

  DELETE FROM public.payments p
   WHERE p.tenant_id = p_tenant_id
     AND p.branch_id = p_branch_id
     AND p.order_id = p_order_id;

  v_metadata := coalesce(v_order.metadata, '{}'::jsonb)
    || jsonb_build_object(
      'stock_restored_at', v_now,
      'stock_restored_by', p_actor_user_id,
      'stock_restore_version', 2
    );

  IF p_mark_deleted THEN
    v_metadata := v_metadata || jsonb_build_object(
      'sales_list_deleted', true,
      'sales_list_deleted_at', v_now,
      'sales_list_deleted_by', p_actor_user_id
    );
  END IF;

  UPDATE public.orders
     SET status = 'cancelled',
         cancelled_by = coalesce(cancelled_by, p_actor_user_id),
         cancelled_reason = coalesce(nullif(trim(p_reason), ''), cancelled_reason, 'Cancelled POS bill'),
         payment_completed_at = NULL,
         payment_completed_by = NULL,
         cash_received = NULL,
         change_amount = NULL,
         paid_total = 0,
         metadata = v_metadata,
         updated_at = v_now
   WHERE id = p_order_id
     AND tenant_id = p_tenant_id
     AND branch_id = p_branch_id;

  order_id := p_order_id;
  restored_ingredient_count := v_restored_count;
  restored_quantity := v_restored_quantity;
  RETURN NEXT;
END;
$function$;

-- Guard the legacy shared dine-in writer after acquiring the existing order lock.
DO $dine_guard$
BEGIN
  IF pg_get_functiondef('app.replace_queued_dine_in_order_tx(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,numeric,numeric,numeric,numeric,jsonb)'::regprocedure) IS DISTINCT FROM $dine_expected$CREATE OR REPLACE FUNCTION app.replace_queued_dine_in_order_tx(p_tenant_id uuid, p_branch_id uuid, p_shift_id uuid, p_actor_user_id uuid, p_order_id uuid, p_table_id uuid, p_items jsonb, p_app_total_amount numeric, p_discount_amount numeric DEFAULT 0, p_gp_amount numeric DEFAULT 0, p_tax_total numeric DEFAULT 0, p_grand_total numeric DEFAULT NULL::numeric, p_tax_lines jsonb DEFAULT '[]'::jsonb)
 RETURNS TABLE(order_id uuid, order_no text, order_status text, created_at timestamp with time zone, total_amount numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_session public.table_bill_sessions%rowtype;
  v_order public.orders%rowtype;
  v_subtotal numeric(12,2) := round(coalesce(p_app_total_amount, 0), 2);
  v_total numeric(12,2) := round(coalesce(p_grand_total, p_app_total_amount - coalesce(p_discount_amount,0) - coalesce(p_gp_amount,0) + coalesce(p_tax_total,0)), 2);
  v_item_count numeric := 0;
  v_add_item_ids uuid[] := array[]::uuid[];
  v_cancel_item_ids uuid[] := array[]::uuid[];
  v_event_hash text;
  v_stock record;
  v_allow_negative_stock boolean := false;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then raise exception 'ITEMS_REQUIRED'; end if;
  select * into v_session from public.table_bill_sessions s where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.table_id=p_table_id and s.status in ('open','ordering') and s.closed_at is null order by s.opened_at desc limit 1 for update;
  if not found then raise exception 'TABLE_BILL_NOT_OPEN'; end if;
  if v_session.order_id is not null and v_session.order_id<>p_order_id then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
  select * into v_order from public.orders o where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.id=p_order_id and o.table_id=p_table_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_order.status<>'queued' then raise exception 'ORDER_NOT_QUEUED'; end if;
  if v_order.order_type<>'dine_in' then raise exception 'ORDER_NOT_DINE_IN'; end if;
  -- Legacy Web/tablet table editors do not yet preserve Native option snapshots.
  -- Do not let such an edit silently erase selected ingredients or special prices.
  if exists (
    select 1 from public.order_items oi
    where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id
      and oi.quantity>0 and oi.metadata ? 'native_selection'
  ) and exists (
    select 1 from jsonb_array_elements(p_items) proposed(value)
    where not (proposed.value ? 'native_selection')
  ) then
    raise exception 'NATIVE_SELECTION_SNAPSHOT_REQUIRED';
  end if;
  -- Never merge two independent Native cart lines with matching printed notes.
  if exists (select 1 from jsonb_array_elements(p_items) proposed(value)
    where proposed.value ? 'native_selection'
      and (jsonb_typeof(proposed.value->'native_selection') <> 'object'
        or nullif(proposed.value->'native_selection'->>'cart_line_id','') is null)
  ) then raise exception 'INVALID_NATIVE_CART_LINE_ID'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) proposed(value)
    where proposed.value ? 'native_selection'
    group by proposed.value->'native_selection'->>'cart_line_id'
    having count(*) > 1
  ) then raise exception 'DUPLICATE_NATIVE_CART_LINE_ID'; end if;
  if not exists(select 1 from public.shifts sh where sh.id=p_shift_id and sh.tenant_id=p_tenant_id and sh.branch_id=p_branch_id and sh.status='open') then raise exception 'SHIFT_NOT_OPEN'; end if;
  create temporary table if not exists pg_temp.dine_in_target_items(product_id uuid not null,notes text,quantity numeric(12,3) not null,unit_price numeric(12,2) not null,line_total numeric(12,2) not null,product_name text,product_active boolean not null,order_item_id uuid,existing_quantity numeric(12,3),delta numeric(12,3)) on commit drop;
  alter table pg_temp.dine_in_target_items add column if not exists native_metadata jsonb not null default '{}'::jsonb;
  alter table pg_temp.dine_in_target_items add column if not exists native_line_id text;
  truncate table pg_temp.dine_in_target_items;
  insert into pg_temp.dine_in_target_items(product_id,notes,quantity,unit_price,line_total,product_name,product_active,native_metadata,native_line_id)
  with normalized_items as (
    select nullif(value->>'product_id','')::uuid product_id,
      nullif(left(trim(coalesce(value->>'notes',value->>'note','')),240),'') notes,
      nullif(value->'native_selection'->>'cart_line_id','') native_line_id,
      sum(nullif(value->>'quantity','')::numeric) quantity,
      max(nullif(value->>'unit_price','')::numeric) unit_price,
      (jsonb_agg(value->'native_selection') filter(where value ? 'native_selection'))->0 native_selection
    from jsonb_array_elements(p_items) value
    group by 1,2,3
  )
  select p.id,ni.notes,ni.quantity,coalesce(ni.unit_price,p.price),
    round(ni.quantity*coalesce(ni.unit_price,p.price),2),p.name,p.is_active,
    case when ni.native_selection is not null then jsonb_build_object('native_selection',ni.native_selection) else '{}'::jsonb end,
    ni.native_line_id
  from normalized_items ni
  join public.products p on p.id=ni.product_id and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id
  where ni.product_id is not null and ni.quantity>0 and ni.quantity<=999;
  select coalesce(sum(quantity),0) into v_item_count from pg_temp.dine_in_target_items;
  if jsonb_array_length(p_items) > 0 and v_item_count < 1 then raise exception 'ITEMS_REQUIRED'; end if;
  update pg_temp.dine_in_target_items ti
  set order_item_id=oi.id,existing_quantity=oi.quantity,delta=ti.quantity-oi.quantity
  from public.order_items oi
  where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
    and oi.product_id=ti.product_id and oi.quantity>0
    and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
    and ((ti.native_line_id is not null and oi.metadata->'native_selection'->>'cart_line_id'=ti.native_line_id)
      or (ti.native_line_id is null and not (coalesce(oi.metadata,'{}'::jsonb) ? 'native_selection')
        and coalesce(oi.notes,'')=coalesce(ti.notes,'')));
  if exists(select 1 from pg_temp.dine_in_target_items ti where ti.product_active=false and ti.order_item_id is null) then raise exception 'PRODUCT_NOT_AVAILABLE'; end if;
  update public.order_items oi set quantity=ti.quantity,unit_price=ti.unit_price,line_total=ti.line_total,notes=ti.notes,name=coalesce(ti.product_name,oi.name),metadata=((coalesce(oi.metadata,'{}'::jsonb)-'bill_line_state'-'native_selection'-'kitchen_delta_quantity'-'kitchen_delta_kind')||ti.native_metadata)||jsonb_build_object('pos_edit_updated_at',now()) from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  with inserted as(insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,name,metadata) select p_tenant_id,p_branch_id,p_order_id,ti.product_id,ti.quantity,ti.unit_price,ti.line_total,ti.notes,ti.product_name,jsonb_build_object('source','pos_dine_in_edit')||ti.native_metadata from pg_temp.dine_in_target_items ti where ti.order_item_id is null returning id,product_id,notes,metadata)
  update pg_temp.dine_in_target_items ti set order_item_id=i.id,existing_quantity=0,delta=ti.quantity from inserted i where ti.order_item_id is null and ti.product_id=i.product_id and ((ti.native_line_id is not null and i.metadata->'native_selection'->>'cart_line_id'=ti.native_line_id) or (ti.native_line_id is null and not (coalesce(i.metadata,'{}'::jsonb) ? 'native_selection') and coalesce(ti.notes,'')=coalesce(i.notes,'')));
  if exists(select 1 from pg_temp.dine_in_target_items where order_item_id is null) then raise exception 'DINE_IN_TARGET_ITEM_BIND_FAILED'; end if;
  update public.order_items oi set metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('kitchen_delta_quantity',ti.delta,'kitchen_delta_kind','add') from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and ti.delta>0 and coalesce(ti.existing_quantity,0)>0 and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  select coalesce(array_agg(order_item_id order by order_item_id),array[]::uuid[]) into v_add_item_ids from pg_temp.dine_in_target_items where order_item_id is not null and delta>0 and coalesce(existing_quantity,0)>0;
  if coalesce(array_length(v_add_item_ids,1),0)>0 then select md5(string_agg(id::text||':'||(metadata->>'kitchen_delta_quantity'),',' order by id)) into v_event_hash from public.order_items where id=any(v_add_item_ids); perform * from app.enqueue_kitchen_order(p_tenant_id,p_branch_id,p_order_id,'order:'||p_order_id::text||':pos-edit:add:'||v_event_hash,'add',v_add_item_ids); update public.order_items set metadata=metadata-'kitchen_delta_quantity'-'kitchen_delta_kind' where id=any(v_add_item_ids); end if;
  update public.order_items oi set quantity=0,line_total=0,metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('bill_line_state','cancelled','cancelled_quantity',oi.quantity,'kitchen_delta_quantity',oi.quantity,'kitchen_delta_kind','cancel','pos_edit_cancelled_at',now()) where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.quantity>0 and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled' and not exists(select 1 from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id);
  update public.order_items oi set metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('kitchen_delta_quantity',abs(ti.delta),'kitchen_delta_kind','cancel') from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and ti.delta<0 and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  select coalesce(array_agg(oi.id order by oi.id),array[]::uuid[]) into v_cancel_item_ids from public.order_items oi where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.metadata->>'kitchen_delta_kind'='cancel' and coalesce((oi.metadata->>'kitchen_delta_quantity')::numeric,0)>0;
  if coalesce(array_length(v_cancel_item_ids,1),0)>0 then select md5(string_agg(id::text||':'||(metadata->>'kitchen_delta_quantity'),',' order by id)) into v_event_hash from public.order_items where id=any(v_cancel_item_ids); perform * from app.enqueue_kitchen_order(p_tenant_id,p_branch_id,p_order_id,'order:'||p_order_id::text||':pos-edit:cancel:'||v_event_hash,'cancel',v_cancel_item_ids); update public.order_items set metadata=metadata-'kitchen_delta_quantity'-'kitchen_delta_kind' where id=any(v_cancel_item_ids); end if;
  -- Legacy Web/Tablet table changes are not affected by the Native-only stock
  -- reconciliation. Canceled Native items retain their selection metadata.
  if exists (
    select 1 from public.order_items oi
    where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id
      and oi.branch_id=p_branch_id and oi.metadata ? 'native_selection'
  ) then
  -- Serialized under the existing queued order lock. Compare required stock
  -- with the actual sale movement ledger, including old table edits that lacked
  -- recipe deduction. A failed inventory update rolls back the entire edit.
  select coalesce(allow_negative_stock,false) into v_allow_negative_stock
  from public.branch_inventory_settings
  where tenant_id=p_tenant_id and branch_id=p_branch_id limit 1;
  for v_stock in
    with desired as (
      select * from app.current_order_ingredient_requirements(
        p_tenant_id,p_branch_id,p_order_id,'dine_in'::public.order_type)
    ), already as (
      select sm.ingredient_id,(-sum(sm.quantity_delta))::bigint qty
      from public.stock_movements sm
      where sm.tenant_id=p_tenant_id and sm.branch_id=p_branch_id
        and sm.ref_table='orders' and sm.ref_id=p_order_id
        and sm.movement_type in ('sale_deduction','sale_void_restore')
      group by sm.ingredient_id
    )
    select coalesce(d.ingredient_id,old.ingredient_id) ingredient_id,
      coalesce(d.required_qty_grams,0)-coalesce(old.qty,0) delta
    from desired d full join already old on old.ingredient_id=d.ingredient_id
    where coalesce(d.required_qty_grams,0)<>coalesce(old.qty,0)
    order by coalesce(d.ingredient_id,old.ingredient_id)
  loop
    update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-v_stock.delta,0)
    where i.id=v_stock.ingredient_id and i.tenant_id=p_tenant_id and i.branch_id=p_branch_id
      and (v_stock.delta<=0 or coalesce(v_allow_negative_stock,false)
        or i.quantity_on_hand>=v_stock.delta);
    if not found then
      raise exception 'DINING_STOCK_UNAVAILABLE:%',v_stock.ingredient_id;
    end if;
    insert into public.stock_movements(
      tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,
      ref_table,ref_id,created_by,request_id)
    values(p_tenant_id,p_branch_id,v_stock.ingredient_id,
      case when v_stock.delta>0 then 'sale_deduction'::public.stock_movement_type
           else 'sale_void_restore'::public.stock_movement_type end,
      -v_stock.delta,'POS dine-in recipe/option stock reconciliation',
      'orders',p_order_id,p_actor_user_id,null);
  end loop;
  end if;
  update public.orders o set shift_id=p_shift_id,subtotal=v_subtotal,discount_amount=coalesce(p_discount_amount,0),gp_amount=coalesce(p_gp_amount,0),total_amount=v_total,tax_total=coalesce(p_tax_total,0),grand_total=v_total,metadata=coalesce(o.metadata,'{}'::jsonb)||jsonb_build_object('tax_lines',coalesce(p_tax_lines,'[]'::jsonb),'updated_from','pos_dine_in_rpc'),updated_at=now() where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.status='queued' returning * into v_order;
  if not found then raise exception 'ORDER_NOT_QUEUED'; end if;
  update public.table_bill_sessions s set order_id=p_order_id,status='ordering',metadata=coalesce(s.metadata,'{}'::jsonb)||jsonb_build_object('last_order_id',p_order_id,'last_order_no',v_order.order_no),updated_at=now() where s.id=v_session.id;
  return query select v_order.id,v_order.order_no,v_order.status::text,v_order.created_at,v_order.total_amount;
end;
$function$
$dine_expected$ THEN
    RAISE EXCEPTION 'POS118_DINE_REPLACE_FUNCTION_DRIFT';
  END IF;
END;
$dine_guard$;
CREATE OR REPLACE FUNCTION app.replace_queued_dine_in_order_tx(p_tenant_id uuid, p_branch_id uuid, p_shift_id uuid, p_actor_user_id uuid, p_order_id uuid, p_table_id uuid, p_items jsonb, p_app_total_amount numeric, p_discount_amount numeric DEFAULT 0, p_gp_amount numeric DEFAULT 0, p_tax_total numeric DEFAULT 0, p_grand_total numeric DEFAULT NULL::numeric, p_tax_lines jsonb DEFAULT '[]'::jsonb)
 RETURNS TABLE(order_id uuid, order_no text, order_status text, created_at timestamp with time zone, total_amount numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
declare
  v_session public.table_bill_sessions%rowtype;
  v_order public.orders%rowtype;
  v_subtotal numeric(12,2) := round(coalesce(p_app_total_amount, 0), 2);
  v_total numeric(12,2) := round(coalesce(p_grand_total, p_app_total_amount - coalesce(p_discount_amount,0) - coalesce(p_gp_amount,0) + coalesce(p_tax_total,0)), 2);
  v_item_count numeric := 0;
  v_add_item_ids uuid[] := array[]::uuid[];
  v_cancel_item_ids uuid[] := array[]::uuid[];
  v_event_hash text;
  v_stock record;
  v_allow_negative_stock boolean := false;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then raise exception 'ITEMS_REQUIRED'; end if;
  select * into v_session from public.table_bill_sessions s where s.tenant_id=p_tenant_id and s.branch_id=p_branch_id and s.table_id=p_table_id and s.status in ('open','ordering') and s.closed_at is null order by s.opened_at desc limit 1 for update;
  if not found then raise exception 'TABLE_BILL_NOT_OPEN'; end if;
  if v_session.order_id is not null and v_session.order_id<>p_order_id then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
  select * into v_order from public.orders o where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.id=p_order_id and o.table_id=p_table_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_order.status<>'queued' then raise exception 'ORDER_NOT_QUEUED'; end if;
  if v_order.order_type<>'dine_in' then raise exception 'ORDER_NOT_DINE_IN'; end if;
  -- A POS-118-origin bill must never enter the legacy writer (including empty
  -- clear-dine-in calls); the scoped edit RPC or approved full cancellation is authoritative.
  if p_tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
     and p_branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
     and exists(select 1 from public.pos118_food_order_origin x
       where x.order_id=p_order_id and x.tenant_id=p_tenant_id and x.branch_id=p_branch_id)
  then raise exception 'POS118_REQUIRES_SCOPED_REPLACEMENT'; end if;
  -- Legacy Web/tablet table editors do not yet preserve Native option snapshots.
  -- Do not let such an edit silently erase selected ingredients or special prices.
  if exists (
    select 1 from public.order_items oi
    where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id
      and oi.quantity>0 and oi.metadata ? 'native_selection'
  ) and exists (
    select 1 from jsonb_array_elements(p_items) proposed(value)
    where not (proposed.value ? 'native_selection')
  ) then
    raise exception 'NATIVE_SELECTION_SNAPSHOT_REQUIRED';
  end if;
  -- Never merge two independent Native cart lines with matching printed notes.
  if exists (select 1 from jsonb_array_elements(p_items) proposed(value)
    where proposed.value ? 'native_selection'
      and (jsonb_typeof(proposed.value->'native_selection') <> 'object'
        or nullif(proposed.value->'native_selection'->>'cart_line_id','') is null)
  ) then raise exception 'INVALID_NATIVE_CART_LINE_ID'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) proposed(value)
    where proposed.value ? 'native_selection'
    group by proposed.value->'native_selection'->>'cart_line_id'
    having count(*) > 1
  ) then raise exception 'DUPLICATE_NATIVE_CART_LINE_ID'; end if;
  if not exists(select 1 from public.shifts sh where sh.id=p_shift_id and sh.tenant_id=p_tenant_id and sh.branch_id=p_branch_id and sh.status='open') then raise exception 'SHIFT_NOT_OPEN'; end if;
  create temporary table if not exists pg_temp.dine_in_target_items(product_id uuid not null,notes text,quantity numeric(12,3) not null,unit_price numeric(12,2) not null,line_total numeric(12,2) not null,product_name text,product_active boolean not null,order_item_id uuid,existing_quantity numeric(12,3),delta numeric(12,3)) on commit drop;
  alter table pg_temp.dine_in_target_items add column if not exists native_metadata jsonb not null default '{}'::jsonb;
  alter table pg_temp.dine_in_target_items add column if not exists native_line_id text;
  truncate table pg_temp.dine_in_target_items;
  insert into pg_temp.dine_in_target_items(product_id,notes,quantity,unit_price,line_total,product_name,product_active,native_metadata,native_line_id)
  with normalized_items as (
    select nullif(value->>'product_id','')::uuid product_id,
      nullif(left(trim(coalesce(value->>'notes',value->>'note','')),240),'') notes,
      nullif(value->'native_selection'->>'cart_line_id','') native_line_id,
      sum(nullif(value->>'quantity','')::numeric) quantity,
      max(nullif(value->>'unit_price','')::numeric) unit_price,
      (jsonb_agg(value->'native_selection') filter(where value ? 'native_selection'))->0 native_selection
    from jsonb_array_elements(p_items) value
    group by 1,2,3
  )
  select p.id,ni.notes,ni.quantity,coalesce(ni.unit_price,p.price),
    round(ni.quantity*coalesce(ni.unit_price,p.price),2),p.name,p.is_active,
    case when ni.native_selection is not null then jsonb_build_object('native_selection',ni.native_selection) else '{}'::jsonb end,
    ni.native_line_id
  from normalized_items ni
  join public.products p on p.id=ni.product_id and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id
  where ni.product_id is not null and ni.quantity>0 and ni.quantity<=999;
  select coalesce(sum(quantity),0) into v_item_count from pg_temp.dine_in_target_items;
  if jsonb_array_length(p_items) > 0 and v_item_count < 1 then raise exception 'ITEMS_REQUIRED'; end if;
  update pg_temp.dine_in_target_items ti
  set order_item_id=oi.id,existing_quantity=oi.quantity,delta=ti.quantity-oi.quantity
  from public.order_items oi
  where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
    and oi.product_id=ti.product_id and oi.quantity>0
    and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
    and ((ti.native_line_id is not null and oi.metadata->'native_selection'->>'cart_line_id'=ti.native_line_id)
      or (ti.native_line_id is null and not (coalesce(oi.metadata,'{}'::jsonb) ? 'native_selection')
        and coalesce(oi.notes,'')=coalesce(ti.notes,'')));
  if exists(select 1 from pg_temp.dine_in_target_items ti where ti.product_active=false and ti.order_item_id is null) then raise exception 'PRODUCT_NOT_AVAILABLE'; end if;
  update public.order_items oi set quantity=ti.quantity,unit_price=ti.unit_price,line_total=ti.line_total,notes=ti.notes,name=coalesce(ti.product_name,oi.name),metadata=((coalesce(oi.metadata,'{}'::jsonb)-'bill_line_state'-'native_selection'-'kitchen_delta_quantity'-'kitchen_delta_kind')||ti.native_metadata)||jsonb_build_object('pos_edit_updated_at',now()) from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  with inserted as(insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,name,metadata) select p_tenant_id,p_branch_id,p_order_id,ti.product_id,ti.quantity,ti.unit_price,ti.line_total,ti.notes,ti.product_name,jsonb_build_object('source','pos_dine_in_edit')||ti.native_metadata from pg_temp.dine_in_target_items ti where ti.order_item_id is null returning id,product_id,notes,metadata)
  update pg_temp.dine_in_target_items ti set order_item_id=i.id,existing_quantity=0,delta=ti.quantity from inserted i where ti.order_item_id is null and ti.product_id=i.product_id and ((ti.native_line_id is not null and i.metadata->'native_selection'->>'cart_line_id'=ti.native_line_id) or (ti.native_line_id is null and not (coalesce(i.metadata,'{}'::jsonb) ? 'native_selection') and coalesce(ti.notes,'')=coalesce(i.notes,'')));
  if exists(select 1 from pg_temp.dine_in_target_items where order_item_id is null) then raise exception 'DINE_IN_TARGET_ITEM_BIND_FAILED'; end if;
  update public.order_items oi set metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('kitchen_delta_quantity',ti.delta,'kitchen_delta_kind','add') from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and ti.delta>0 and coalesce(ti.existing_quantity,0)>0 and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  select coalesce(array_agg(order_item_id order by order_item_id),array[]::uuid[]) into v_add_item_ids from pg_temp.dine_in_target_items where order_item_id is not null and delta>0 and coalesce(existing_quantity,0)>0;
  if coalesce(array_length(v_add_item_ids,1),0)>0 then select md5(string_agg(id::text||':'||(metadata->>'kitchen_delta_quantity'),',' order by id)) into v_event_hash from public.order_items where id=any(v_add_item_ids); perform * from app.enqueue_kitchen_order(p_tenant_id,p_branch_id,p_order_id,'order:'||p_order_id::text||':pos-edit:add:'||v_event_hash,'add',v_add_item_ids); update public.order_items set metadata=metadata-'kitchen_delta_quantity'-'kitchen_delta_kind' where id=any(v_add_item_ids); end if;
  update public.order_items oi set quantity=0,line_total=0,metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('bill_line_state','cancelled','cancelled_quantity',oi.quantity,'kitchen_delta_quantity',oi.quantity,'kitchen_delta_kind','cancel','pos_edit_cancelled_at',now()) where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.quantity>0 and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled' and not exists(select 1 from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id);
  update public.order_items oi set metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('kitchen_delta_quantity',abs(ti.delta),'kitchen_delta_kind','cancel') from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and ti.delta<0 and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  select coalesce(array_agg(oi.id order by oi.id),array[]::uuid[]) into v_cancel_item_ids from public.order_items oi where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.metadata->>'kitchen_delta_kind'='cancel' and coalesce((oi.metadata->>'kitchen_delta_quantity')::numeric,0)>0;
  if coalesce(array_length(v_cancel_item_ids,1),0)>0 then select md5(string_agg(id::text||':'||(metadata->>'kitchen_delta_quantity'),',' order by id)) into v_event_hash from public.order_items where id=any(v_cancel_item_ids); perform * from app.enqueue_kitchen_order(p_tenant_id,p_branch_id,p_order_id,'order:'||p_order_id::text||':pos-edit:cancel:'||v_event_hash,'cancel',v_cancel_item_ids); update public.order_items set metadata=metadata-'kitchen_delta_quantity'-'kitchen_delta_kind' where id=any(v_cancel_item_ids); end if;
  -- Legacy Web/Tablet table changes are not affected by the Native-only stock
  -- reconciliation. Canceled Native items retain their selection metadata.
  if exists (
    select 1 from public.order_items oi
    where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id
      and oi.branch_id=p_branch_id and oi.metadata ? 'native_selection'
  ) then
  -- Serialized under the existing queued order lock. Compare required stock
  -- with the actual sale movement ledger, including old table edits that lacked
  -- recipe deduction. A failed inventory update rolls back the entire edit.
  select coalesce(allow_negative_stock,false) into v_allow_negative_stock
  from public.branch_inventory_settings
  where tenant_id=p_tenant_id and branch_id=p_branch_id limit 1;
  for v_stock in
    with desired as (
      select * from app.current_order_ingredient_requirements(
        p_tenant_id,p_branch_id,p_order_id,'dine_in'::public.order_type)
    ), already as (
      select sm.ingredient_id,(-sum(sm.quantity_delta))::bigint qty
      from public.stock_movements sm
      where sm.tenant_id=p_tenant_id and sm.branch_id=p_branch_id
        and sm.ref_table='orders' and sm.ref_id=p_order_id
        and sm.movement_type in ('sale_deduction','sale_void_restore')
      group by sm.ingredient_id
    )
    select coalesce(d.ingredient_id,old.ingredient_id) ingredient_id,
      coalesce(d.required_qty_grams,0)-coalesce(old.qty,0) delta
    from desired d full join already old on old.ingredient_id=d.ingredient_id
    where coalesce(d.required_qty_grams,0)<>coalesce(old.qty,0)
    order by coalesce(d.ingredient_id,old.ingredient_id)
  loop
    update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-v_stock.delta,0)
    where i.id=v_stock.ingredient_id and i.tenant_id=p_tenant_id and i.branch_id=p_branch_id
      and (v_stock.delta<=0 or coalesce(v_allow_negative_stock,false)
        or i.quantity_on_hand>=v_stock.delta);
    if not found then
      raise exception 'DINING_STOCK_UNAVAILABLE:%',v_stock.ingredient_id;
    end if;
    insert into public.stock_movements(
      tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,
      ref_table,ref_id,created_by,request_id)
    values(p_tenant_id,p_branch_id,v_stock.ingredient_id,
      case when v_stock.delta>0 then 'sale_deduction'::public.stock_movement_type
           else 'sale_void_restore'::public.stock_movement_type end,
      -v_stock.delta,'POS dine-in recipe/option stock reconciliation',
      'orders',p_order_id,p_actor_user_id,null);
  end loop;
  end if;
  update public.orders o set shift_id=p_shift_id,subtotal=v_subtotal,discount_amount=coalesce(p_discount_amount,0),gp_amount=coalesce(p_gp_amount,0),total_amount=v_total,tax_total=coalesce(p_tax_total,0),grand_total=v_total,metadata=coalesce(o.metadata,'{}'::jsonb)||jsonb_build_object('tax_lines',coalesce(p_tax_lines,'[]'::jsonb),'updated_from','pos_dine_in_rpc'),updated_at=now() where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id and o.status='queued' returning * into v_order;
  if not found then raise exception 'ORDER_NOT_QUEUED'; end if;
  update public.table_bill_sessions s set order_id=p_order_id,status='ordering',metadata=coalesce(s.metadata,'{}'::jsonb)||jsonb_build_object('last_order_id',p_order_id,'last_order_no',v_order.order_no),updated_at=now() where s.id=v_session.id;
  return query select v_order.id,v_order.order_no,v_order.status::text,v_order.created_at,v_order.total_amount;
end;
$function$;

commit;
