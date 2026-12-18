-- SOURCE CANDIDATE ONLY. Never apply until the exact trigger adapters, API,
-- UI, permissions, checkout/cancel UAT and owner-approved migration are ready.
begin;

-- Transaction ownership lives outside client-visible order JSON. Legacy
-- order writes cannot acquire the private writer transaction marker.
create table public.custom_restaurant_order_state (
  tenant_id uuid not null, branch_id uuid not null, order_id uuid not null,
  revision integer not null check(revision between 0 and 100000),
  writer_txid bigint,
  payment_txid bigint,
  primary key(tenant_id,branch_id,order_id)
);
create table public.custom_restaurant_order_requests (
  tenant_id uuid not null, branch_id uuid not null, request_id text not null,
  order_id uuid not null, revision integer not null, request_payload jsonb not null,
  response jsonb not null, created_at timestamptz not null default now(),
  primary key(tenant_id,branch_id,request_id)
);
-- A negative outcome is durable and serialized with the request ledger.
-- Delayed requests must never commit after the cashier abandons the ID.
create table public.custom_restaurant_abandoned_requests (
  tenant_id uuid not null, branch_id uuid not null, request_id text not null,
  shift_id uuid not null, actor_id uuid not null, abandoned_at timestamptz not null default now(),
  primary key(tenant_id,branch_id,request_id)
);
alter table public.custom_restaurant_abandoned_requests enable row level security;
revoke all on public.custom_restaurant_abandoned_requests from public,anon,authenticated;
grant select,insert on public.custom_restaurant_abandoned_requests to service_role;

alter table public.custom_restaurant_order_state enable row level security;
alter table public.custom_restaurant_order_requests enable row level security;
revoke all on public.custom_restaurant_order_state,public.custom_restaurant_order_requests from public,anon,authenticated;
grant select,insert,update on public.custom_restaurant_order_state to service_role;
grant select,insert on public.custom_restaurant_order_requests to service_role;

-- Existing protected price trigger has a narrow CUSTOM return branch only
-- after this trigger runs. It rejects forged metadata and legacy mutations.
create function app.custom_restaurant_guard_item_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare
  state public.custom_restaurant_order_state%rowtype;
  item public.order_items%rowtype;
begin
  if tg_op='DELETE' then item:=old; else item:=new; end if;
  select * into state from public.custom_restaurant_order_state s
    where s.tenant_id=item.tenant_id and s.branch_id=item.branch_id and s.order_id=item.order_id;
  if not found then
    if coalesce(item.metadata,'{}'::jsonb) ? 'custom_restaurant_choice' then
      raise exception 'RESTAURANT_UNREGISTERED_ITEM';
    end if;
    if tg_op='UPDATE' and exists(select 1 from public.custom_restaurant_order_state s
      where s.tenant_id=old.tenant_id and s.branch_id=old.branch_id and s.order_id=old.order_id)
      then raise exception 'RESTAURANT_LEGACY_WRITE_DENIED'; end if;
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  if tg_op='DELETE' or state.writer_txid is distinct from txid_current() then
    raise exception 'RESTAURANT_LEGACY_WRITE_DENIED';
  end if;
  if tg_op='UPDATE' and (new.tenant_id,new.branch_id,new.order_id,new.product_id,new.id)
     is distinct from (old.tenant_id,old.branch_id,old.order_id,old.product_id,old.id) then
    raise exception 'RESTAURANT_ITEM_IDENTITY_CHANGED';
  end if;
  if jsonb_typeof(new.metadata->'custom_restaurant_choice') is distinct from 'object' or
     jsonb_typeof(new.metadata->'custom_restaurant_recipe_snapshot') is distinct from 'array' or
     new.metadata ? 'native_selection' or
     nullif(new.metadata->>'custom_restaurant_line_id','') is null or
     new.quantity is null or new.quantity<>trunc(new.quantity) or new.quantity not between 0 and 999 or
     new.unit_price is distinct from ((new.metadata->'custom_restaurant_choice'->>'unitPriceSatang')::numeric/100) or
     new.line_total is distinct from round(new.unit_price*new.quantity,2) or
     (new.quantity=0 and (tg_op<>'UPDATE' or coalesce(new.metadata->>'bill_line_state','')<>'cancelled'))
     then raise exception 'RESTAURANT_INVALID_PERSISTED_LINE'; end if;
  return new;
end $$;
revoke all on function app.custom_restaurant_guard_item_v1() from public,anon,authenticated;
-- Alphabetically before trg_order_items_enforce_catalog_price. Do not disable
-- or replace the existing trigger; its reviewed adapter is a separate file.
create trigger aa_custom_restaurant_guard_item_v1 before insert or update or delete on public.order_items
  for each row execute function app.custom_restaurant_guard_item_v1();

-- Legacy update paths must not change the financial snapshot or order identity.
-- Canonical payment and void can still change paid_total/status/audit fields.
create function app.custom_restaurant_guard_order_v1() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare state public.custom_restaurant_order_state%rowtype;
begin
  select * into state from public.custom_restaurant_order_state s where s.tenant_id=old.tenant_id and s.branch_id=old.branch_id and s.order_id=old.id;
  if found and old.status='queued' and new.status::text in ('completed','paid','closed','cleared')
    and state.payment_txid is distinct from txid_current() then
    raise exception 'RESTAURANT_CANONICAL_PAYMENT_REQUIRED';
  end if;
  if found and state.writer_txid is distinct from txid_current() and
    ((new.id,new.tenant_id,new.branch_id,new.shift_id,new.table_id,new.order_type,new.channel,new.order_no,
       new.subtotal,new.discount_amount,new.gp_amount,new.tax_total,new.total_amount,new.grand_total)
     is distinct from (old.id,old.tenant_id,old.branch_id,old.shift_id,old.table_id,old.order_type,old.channel,old.order_no,
       old.subtotal,old.discount_amount,old.gp_amount,old.tax_total,old.total_amount,old.grand_total)
     or new.metadata->'tax_lines' is distinct from old.metadata->'tax_lines'
     or new.metadata->'custom_restaurant_revision' is distinct from old.metadata->'custom_restaurant_revision'
     or new.metadata->'custom_restaurant_writer' is distinct from old.metadata->'custom_restaurant_writer'
     or new.metadata->'custom_restaurant_member_id' is distinct from old.metadata->'custom_restaurant_member_id'
     or new.metadata->'member_code' is distinct from old.metadata->'member_code'
     or new.metadata->'member_name' is distinct from old.metadata->'member_name'
     or new.metadata->'member_phone' is distinct from old.metadata->'member_phone'
     or new.metadata->'member_points' is distinct from old.metadata->'member_points'
     or new.metadata->'member_stamps' is distinct from old.metadata->'member_stamps') then
    raise exception 'RESTAURANT_LEGACY_ORDER_WRITE_DENIED';
  end if;
  return new;
end $$;
revoke all on function app.custom_restaurant_guard_order_v1() from public,anon,authenticated;
create trigger aa_custom_restaurant_guard_order_v1 before update on public.orders
  for each row execute function app.custom_restaurant_guard_order_v1();

-- Normalize a selection without trusting ordering or duplicate extra portions.
create function app.custom_restaurant_normalize_selection_v1(p_selection jsonb)
returns jsonb language plpgsql immutable security invoker set search_path=pg_catalog,public,pg_temp as $$
declare
  extras jsonb;
  total numeric;
begin
  if jsonb_typeof(p_selection) is distinct from 'object' or
    coalesce(p_selection->>'priceKind','') not in ('normal','special') or
    jsonb_typeof(p_selection->'extraPortions') is distinct from 'array' or
    jsonb_array_length(p_selection->'extraPortions')>20 then raise exception 'RESTAURANT_INVALID_SELECTION'; end if;
  if exists(select 1 from jsonb_array_elements(p_selection->'extraPortions') e
    where jsonb_typeof(e) is distinct from 'object' or jsonb_typeof(e->'quantity') is distinct from 'number'
      or (e->>'quantity')::numeric<>trunc((e->>'quantity')::numeric)
      or (e->>'quantity')::numeric not between 1 and 10
      or nullif(e->>'ingredientId','') is null) then raise exception 'RESTAURANT_INVALID_EXTRA'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('ingredientId',(e->>'ingredientId')::uuid,'quantity',(e->>'quantity')::integer)
     order by (e->>'ingredientId')::uuid),'[]'::jsonb),coalesce(sum((e->>'quantity')::numeric),0)
    into extras,total from jsonb_array_elements(p_selection->'extraPortions') e;
  if total>10 or (select count(distinct e->>'ingredientId') from jsonb_array_elements(extras) e)<>jsonb_array_length(extras)
    then raise exception 'RESTAURANT_INVALID_EXTRA'; end if;
  return jsonb_build_object('priceKind',p_selection->>'priceKind',
    'includedIngredientId',nullif(p_selection->>'includedIngredientId','')::uuid,'extraPortions',extras);
end $$;
revoke all on function app.custom_restaurant_normalize_selection_v1(jsonb) from public,anon,authenticated;
grant execute on function app.custom_restaurant_normalize_selection_v1(jsonb) to service_role;

-- Called only INSIDE the write transaction. Shared settings lock is the same
-- key used exclusively by the manager settings RPC. Existing recipe/product
-- rows are locked by the writer; never use this return value as a separate write.
create function app.custom_restaurant_locked_line_v1(
  p_tenant uuid,p_branch uuid,p_product uuid,p_order_type text,p_selection jsonb
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public,pg_temp as $$
declare
  product public.products%rowtype;
  r record;
  base numeric;
  extra numeric:=0;
  choice_count integer:=0;
  picked integer:=0;
  extra_count integer:=0;
  included uuid:=nullif(p_selection->>'includedIngredientId','')::uuid;
  portions jsonb:='[]'::jsonb;
  recipe_snapshot jsonb:='[]'::jsonb;
  portion_count integer;
  additional integer;
begin
  select * into product from public.products p where p.id=p_product and p.tenant_id=p_tenant and p.branch_id=p_branch
    and p.is_active for share;
  if not found then raise exception 'RESTAURANT_PRODUCT_NOT_FOUND'; end if;
  base:=case when p_selection->>'priceKind'='special' then nullif(product.metadata->>'special_price','')::numeric else product.price end;
  if base is null or base<0 or base<>round(base,2) or base>99999999 then raise exception 'RESTAURANT_INVALID_MENU_PRICE'; end if;
  if exists(select 1 from public.recipes x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.product_id=p_product
    and (not coalesce(x.applies_when_takeaway_only,false) or p_order_type='takeaway') group by x.ingredient_id having count(*)>1)
    then raise exception 'RESTAURANT_AMBIGUOUS_RECIPE'; end if;
  for r in select x.ingredient_id,x.quantity_per_item,i.name,
    coalesce(c.is_choice,false) is_choice,c.extra_price_satang,c.revision
    from public.recipes x left join public.ingredients i on i.id=x.ingredient_id and i.tenant_id=x.tenant_id and i.branch_id=x.branch_id
    left join public.custom_restaurant_ingredient_choices c on c.tenant_id=x.tenant_id and c.branch_id=x.branch_id and c.ingredient_id=x.ingredient_id
    where x.tenant_id=p_tenant and x.branch_id=p_branch and x.product_id=p_product
      and (not coalesce(x.applies_when_takeaway_only,false) or p_order_type='takeaway')
    order by x.ingredient_id
  loop
    if r.name is null or r.quantity_per_item is null or r.quantity_per_item<=0 or r.quantity_per_item>100000000
      then raise exception 'RESTAURANT_INVALID_RECIPE'; end if;
    portion_count:=1;
    if r.is_choice then
      choice_count:=choice_count+1;
      if r.name like 'STOCK:%' or left(r.name,13)='__archived__:' then raise exception 'RESTAURANT_INVALID_CHOICE'; end if;
      select coalesce(max((e->>'quantity')::integer),0) into additional from jsonb_array_elements(p_selection->'extraPortions') e
        where (e->>'ingredientId')::uuid=r.ingredient_id;
      if additional>0 then
        if r.extra_price_satang is null then raise exception 'RESTAURANT_EXTRA_PRICE_REQUIRED'; end if;
        extra_count:=extra_count+1;
        extra:=extra+additional*r.extra_price_satang::numeric;
      end if;
      if included=r.ingredient_id then picked:=picked+1; end if;
      portion_count:=additional+case when included=r.ingredient_id then 1 else 0 end;
      if portion_count>0 then
        portions:=portions||jsonb_build_array(jsonb_build_object('ingredientId',r.ingredient_id,'name',r.name,
          'portionCount',portion_count,'recipeQuantityPerPortion',r.quantity_per_item,'extraPriceSatang',r.extra_price_satang,'configRevision',r.revision));
      end if;
    end if;
    if portion_count>0 then
      recipe_snapshot:=recipe_snapshot||jsonb_build_array(jsonb_build_object('ingredientId',r.ingredient_id,'quantityPerItem',r.quantity_per_item*portion_count));
    end if;
    if jsonb_array_length(recipe_snapshot)>100 then raise exception 'RESTAURANT_RECIPE_LIMIT'; end if;
  end loop;
  if (choice_count>0 and picked<>1) or (choice_count=0 and included is not null) or
     extra_count<>jsonb_array_length(p_selection->'extraPortions') or base*100+extra>9999999999
    then raise exception 'RESTAURANT_CHOICE_OUT_OF_SCOPE'; end if;
  return jsonb_build_object('name',product.name,'quote',jsonb_build_object(
    'basePriceSatang',base*100,'extraPriceSatang',extra,'unitPriceSatang',base*100+extra,
    'includedIngredientId',included,'priceKind',p_selection->>'priceKind','portions',portions),
    'recipe',recipe_snapshot);
end $$;
revoke all on function app.custom_restaurant_locked_line_v1(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function app.custom_restaurant_locked_line_v1(uuid,uuid,uuid,text,jsonb) to service_role;

-- Writer requires the reviewed adapters before any mutation. The marker is
-- installed in the adapter transaction, not by an API setting or a client.
create table public.custom_restaurant_writer_release_guard(version integer primary key check(version=1));
alter table public.custom_restaurant_writer_release_guard enable row level security;
revoke all on public.custom_restaurant_writer_release_guard from public,anon,authenticated;
grant select on public.custom_restaurant_writer_release_guard to service_role;

-- Shared DB defense in depth: current branch scope and explicit grant. The
-- API additionally enforces contract, operational flags and branch allowlist.
create function app.custom_restaurant_scope_granted_v1(p_tenant uuid,p_branch uuid)
returns boolean language sql stable security invoker set search_path=pg_catalog,public,pg_temp as $
  select not (not exists(select 1 from public.branches b where b.id=p_branch and b.tenant_id=p_tenant and b.is_active) or
    not exists(select 1 from public.package_feature_catalog c where c.code='custom_restaurant_franchise' and c.is_active) or
    not coalesce((select case when count(*) filter(where f.branch_id=p_branch)>0
      then count(*) filter(where f.branch_id=p_branch)=1 and bool_and(f.is_enabled) filter(where f.branch_id=p_branch)
      else count(*) filter(where f.branch_id is null)=1 and bool_and(f.is_enabled) filter(where f.branch_id is null) end
      from public.tenant_feature_subscriptions f where f.tenant_id=p_tenant and f.feature_code='custom_restaurant_franchise'
      and (f.branch_id=p_branch or f.branch_id is null)),false));
$;
revoke all on function app.custom_restaurant_scope_granted_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function app.custom_restaurant_scope_granted_v1(uuid,uuid) to service_role;

create function public.custom_restaurant_write_order_v1(
 p_tenant uuid,p_branch uuid,p_shift uuid,p_actor uuid,p_order_id uuid,p_table uuid,p_order_type text,
 p_request_id text,p_expected_revision integer,p_order_no text,p_items jsonb,p_financial jsonb
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public,app,pg_temp set lock_timeout='5s' as $$
declare
  order_row public.orders%rowtype;
  prior public.custom_restaurant_order_requests%rowtype;
  state public.custom_restaurant_order_state%rowtype;
  old_line public.order_items%rowtype;
  input_line jsonb;
  resolved jsonb;
  selection jsonb;
  v_metadata jsonb;
  line_id uuid;
  product_id uuid;
  item_qty numeric;
  line_unit numeric;
  v_notes text;
  v_receipt_notes text;
  product_name text;
  v_order_no text;
  keep_ids uuid[]:='{}';
  target_order_id uuid:=p_order_id;
  current_revision integer;
  invoice_subtotal numeric:=0;
  discount numeric;
  tax numeric;
  total numeric;
  stock record;
  session_row public.table_bill_sessions%rowtype;
  allow_negative boolean;
  request_payload jsonb;
  response jsonb;
begin
  if not exists(select 1 from public.custom_restaurant_writer_release_guard where version=1) then
    raise exception 'RESTAURANT_WRITER_NOT_RELEASED'; end if;
  if p_tenant is null or p_branch is null or p_shift is null or p_actor is null or p_order_type is null or p_order_type not in ('dine_in','takeaway') or p_expected_revision is null or
    length(coalesce(p_request_id,'')) not between 8 and 128 or jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_array_length(p_items)>100 or (p_order_id is null and jsonb_array_length(p_items)=0)
    or jsonb_typeof(p_financial) is distinct from 'object' or
    (p_order_type='dine_in' and p_table is null) or (p_order_type='takeaway' and p_table is not null)
    then raise exception 'RESTAURANT_INVALID_ORDER'; end if;
  -- Extra defense: explicit branch override beats explicit tenant grant; no
  -- package-default entitlement. API must also enforce active CUSTOM contract.
  if not app.custom_restaurant_scope_granted_v1(p_tenant,p_branch)
    then raise exception 'RESTAURANT_WRITER_NOT_AUTHORIZED'; end if;
  perform 1 from public.shifts s where s.id=p_shift and s.tenant_id=p_tenant and s.branch_id=p_branch and s.status='open' for share;
  if not found then raise exception 'RESTAURANT_SHIFT_CLOSED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('restaurant-request:'||p_tenant::text||':'||p_branch::text||':'||p_request_id,0));
  if exists(select 1 from public.custom_restaurant_abandoned_requests a
    where a.tenant_id=p_tenant and a.branch_id=p_branch and a.request_id=p_request_id) then
    raise exception 'RESTAURANT_REQUEST_ABANDONED'; end if;
  request_payload:=jsonb_build_object('shift',p_shift,'actor',p_actor,'orderId',p_order_id,'tableId',p_table,'orderType',p_order_type,
     'expectedRevision',p_expected_revision,'orderNo',p_order_no,'items',p_items,'financial',p_financial);
  select * into prior from public.custom_restaurant_order_requests r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.request_id=p_request_id;
  if found then
    if prior.request_payload is distinct from request_payload then raise exception 'RESTAURANT_REQUEST_CONFLICT'; end if;
    return prior.response||jsonb_build_object('duplicate',true);
  end if;
  if p_order_id is null then
    if p_expected_revision<>0 then raise exception 'RESTAURANT_INVALID_NEW_ORDER'; end if;
    v_order_no:=coalesce(p_order_no,public.next_pos_order_no(p_tenant,p_branch,case when p_order_type='dine_in' then 'DIN' else 'TKO' end));
    if length(coalesce(v_order_no,'')) not between 3 and 80 then raise exception 'RESTAURANT_INVALID_NEW_ORDER'; end if;
    target_order_id:=gen_random_uuid();
    current_revision:=0;
    insert into public.custom_restaurant_order_state(tenant_id,branch_id,order_id,revision,writer_txid)
      values(p_tenant,p_branch,target_order_id,0,txid_current());
  else
    select * into order_row from public.orders o where o.id=p_order_id and o.tenant_id=p_tenant and o.branch_id=p_branch
      and o.shift_id=p_shift and o.status='queued' and o.order_type::text=p_order_type and o.table_id is not distinct from p_table for update;
    if not found then raise exception 'RESTAURANT_ORDER_OUT_OF_SCOPE'; end if;
    select * into state from public.custom_restaurant_order_state s where s.tenant_id=p_tenant and s.branch_id=p_branch and s.order_id=p_order_id for update;
    if not found or state.revision<>p_expected_revision then raise exception 'RESTAURANT_REVISION_CONFLICT'; end if;
    current_revision:=state.revision;
    update public.custom_restaurant_order_state s set writer_txid=txid_current() where s.tenant_id=p_tenant and s.branch_id=p_branch and s.order_id=p_order_id;
  end if;
  -- Existing orders are always locked BEFORE the table session, matching
  -- canonical cancellation/payment lock order. New orders hold the session
  -- before inserting the order (no existing order row to lock).
  if p_order_type='dine_in' then
    select * into session_row from public.table_bill_sessions s where s.tenant_id=p_tenant and s.branch_id=p_branch
      and s.table_id=p_table and s.status in ('open','ordering') and s.closed_at is null
      order by s.opened_at desc limit 1 for update;
    if not found or (session_row.order_id is not null and session_row.order_id is distinct from p_order_id)
      then raise exception 'RESTAURANT_TABLE_SESSION_CONFLICT'; end if;
  end if;
  -- Multiple cashier transactions can share the settings lock; manager edits
  -- wait. Lock products and existing recipe rows by stable ID, before quoting.
  perform pg_advisory_xact_lock_shared(hashtextextended('custom-restaurant-media:'||p_tenant::text,0));
  perform 1 from public.products p where p.tenant_id=p_tenant and p.branch_id=p_branch and p.id in
    (select (e->>'productId')::uuid from jsonb_array_elements(p_items) e) order by p.id for update;
  perform 1 from public.recipes r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.product_id in
    (select (e->>'productId')::uuid from jsonb_array_elements(p_items) e) order by r.product_id,r.ingredient_id for share;
  -- Create zero-total placeholder inside same transaction. Existing table
  -- binding/currency guards remain active; statement cannot commit partially.
  if p_order_id is null then
    insert into public.orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,table_id,
      subtotal,discount_amount,gp_amount,tax_total,total_amount,grand_total,status,created_by,request_id,metadata)
    values(target_order_id,p_tenant,p_branch,p_shift,v_order_no,p_order_type::public.order_type,'main',p_table,
      0,0,0,0,0,0,'queued',p_actor,'custom-restaurant:'||p_request_id,jsonb_build_object('custom_restaurant_writer',1));
  end if;

  for input_line in select e from jsonb_array_elements(p_items) e loop
    line_id:=(input_line->>'cartLineId')::uuid; product_id:=(input_line->>'productId')::uuid;
    item_qty:=(input_line->>'quantity')::numeric; v_notes:=coalesce(input_line->>'note','');
    if line_id is null or product_id is null or item_qty is null or item_qty<>trunc(item_qty) or item_qty not between 1 and 999 or length(v_notes)>500
      or line_id=any(keep_ids) then raise exception 'RESTAURANT_INVALID_CART_LINE'; end if;
    keep_ids:=array_append(keep_ids,line_id);
    selection:=app.custom_restaurant_normalize_selection_v1(input_line->'selection');
    select * into old_line from public.order_items oi where oi.tenant_id=p_tenant and oi.branch_id=p_branch
      and oi.order_id=target_order_id and oi.id=line_id;
    if found then
      if old_line.product_id<>product_id or old_line.quantity=0 then raise exception 'RESTAURANT_LINE_REUSE_DENIED'; end if;
      if old_line.metadata->'custom_restaurant_selection' is not distinct from selection then
        -- Historical amounts and recipe quantities remain immutable if only
        -- quantity/note changes. A changed selection is freshly quoted.
        resolved:=jsonb_build_object('name',old_line.name,'quote',old_line.metadata->'custom_restaurant_choice',
          'recipe',old_line.metadata->'custom_restaurant_recipe_snapshot');
      else
        resolved:=app.custom_restaurant_locked_line_v1(p_tenant,p_branch,product_id,p_order_type,selection);
      end if;
    else
      resolved:=app.custom_restaurant_locked_line_v1(p_tenant,p_branch,product_id,p_order_type,selection);
    end if;
    if resolved->'quote' is distinct from input_line->'expectedQuote' then raise exception 'RESTAURANT_QUOTE_CHANGED'; end if;
    line_unit:=(resolved->'quote'->>'unitPriceSatang')::numeric/100;
    product_name:=resolved->>'name';
    -- Receipt keeps the serving choice; food ticket reads the raw note so
    -- ingredient text is not duplicated on preparation slips.
    select concat_ws(' / ',nullif(case when selection->>'priceKind'='special' then 'พิเศษ' else '' end,''),
      nullif((select string_agg((part->>'name')||' x '||(part->>'portionCount'),', ' order by part->>'ingredientId')
        from jsonb_array_elements(resolved->'quote'->'portions') part),''),
      nullif(v_notes,'')) into v_receipt_notes;
    v_metadata:=jsonb_build_object('custom_restaurant_note',v_notes,'custom_restaurant_line_id',line_id,'custom_restaurant_selection',selection,
      'custom_restaurant_choice',resolved->'quote','custom_restaurant_recipe_snapshot',resolved->'recipe');
    if old_line.id is not null then
      update public.order_items oi set quantity=item_qty,unit_price=line_unit,line_total=round(item_qty*line_unit,2),notes=v_receipt_notes,
        name=product_name,metadata=(coalesce(oi.metadata,'{}'::jsonb)-'bill_line_state')||v_metadata
      where oi.id=line_id and oi.tenant_id=p_tenant and oi.branch_id=p_branch and oi.order_id=target_order_id;
    else
      insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,name,quantity,unit_price,line_total,notes,metadata)
        values(line_id,p_tenant,p_branch,target_order_id,product_id,product_name,item_qty,line_unit,round(item_qty*line_unit,2),v_receipt_notes,v_metadata);
    end if;
    invoice_subtotal:=invoice_subtotal+round(item_qty*line_unit,2);
  end loop;
  update public.order_items oi set quantity=0,line_total=0,
    metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('bill_line_state','cancelled','cancelled_quantity',oi.quantity)
    where oi.tenant_id=p_tenant and oi.branch_id=p_branch and oi.order_id=target_order_id and oi.quantity>0 and not(oi.id=any(keep_ids));

  discount:=(p_financial->>'discountAmount')::numeric; tax:=(p_financial->>'taxTotal')::numeric;
  total:=round(greatest(0,invoice_subtotal-discount+tax),2);
  -- Financial inputs are server-calculated by the existing tax/discount rules;
  -- reject stale quote/total, never trust a client subtotal or price.
  if invoice_subtotal is distinct from (p_financial->>'subtotal')::numeric or discount is null or discount<0 or discount>invoice_subtotal
    or discount<>round(discount,2) or tax is null or tax<>round(tax,2)
    or total is distinct from (p_financial->>'grandTotal')::numeric or jsonb_typeof(p_financial->'taxLines') is distinct from 'array'
    then raise exception 'RESTAURANT_FINANCIAL_CONFLICT'; end if;
  select coalesce(b.allow_negative_stock,false) into allow_negative from public.branch_inventory_settings b
    where b.tenant_id=p_tenant and b.branch_id=p_branch;
  -- Reconcile against the NET actual sale ledger, not catalog rows added after
  -- ordering. Stable ingredient order matches canonical stock lock discipline.
  for stock in with desired as (
    select (r->>'ingredientId')::uuid ingredient_id,sum(round(oi.quantity*(r->>'quantityPerItem')::numeric,0)) amount
    from public.order_items oi cross join lateral jsonb_array_elements(oi.metadata->'custom_restaurant_recipe_snapshot') r
    where oi.tenant_id=p_tenant and oi.branch_id=p_branch and oi.order_id=target_order_id and oi.quantity>0 group by 1
  ), already as (
    select sm.ingredient_id,-sum(sm.quantity_delta) amount from public.stock_movements sm
    where sm.tenant_id=p_tenant and sm.branch_id=p_branch and sm.ref_table='orders' and sm.ref_id=target_order_id
       and sm.movement_type in ('sale_deduction','sale_void_restore') group by sm.ingredient_id
  )
  select coalesce(d.ingredient_id,a.ingredient_id) ingredient_id,coalesce(d.amount,0)-coalesce(a.amount,0) delta,coalesce(a.amount,0) already
    from desired d full join already a on a.ingredient_id=d.ingredient_id
    where coalesce(d.amount,0)<>coalesce(a.amount,0) or coalesce(a.amount,0)<0 order by 1
  loop
    if stock.already<0 then raise exception 'RESTAURANT_STOCK_LEDGER_CONFLICT'; end if;
    update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-stock.delta,0),updated_at=now()
      where i.tenant_id=p_tenant and i.branch_id=p_branch and i.id=stock.ingredient_id
      and (stock.delta<=0 or coalesce(allow_negative,false) or i.quantity_on_hand>=stock.delta);
    if not found then raise exception 'RESTAURANT_INSUFFICIENT_STOCK:%',stock.ingredient_id; end if;
    insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
      values(p_tenant,p_branch,stock.ingredient_id,case when stock.delta>0 then 'sale_deduction'::public.stock_movement_type
        else 'sale_void_restore'::public.stock_movement_type end,-stock.delta,'CUSTOM restaurant recipe reconciliation','orders',target_order_id,p_actor,null);
  end loop;
  update public.orders o set subtotal=invoice_subtotal,discount_amount=discount,gp_amount=0,tax_total=tax,
    total_amount=total,grand_total=total,metadata=coalesce(o.metadata,'{}'::jsonb)||jsonb_build_object('tax_lines',p_financial->'taxLines','custom_restaurant_writer',1,
      'custom_restaurant_revision',current_revision+1,'custom_restaurant_member_id',p_financial->'member'->>'id',
      'member_name',p_financial->'member'->>'name','member_phone',p_financial->'member'->>'phone',
      'member_code',p_financial->'member'->>'code','member_points',p_financial->'member'->'points',
      'member_stamps',p_financial->'member'->'stamps'),
    updated_at=now() where o.tenant_id=p_tenant and o.branch_id=p_branch and o.id=target_order_id and o.status='queued' returning * into order_row;
  if not found then raise exception 'RESTAURANT_ORDER_STATE_CONFLICT'; end if;
  update public.custom_restaurant_order_state s set revision=current_revision+1,writer_txid=null
    where s.tenant_id=p_tenant and s.branch_id=p_branch and s.order_id=target_order_id;
  response:=jsonb_build_object('orderId',target_order_id,'orderNo',order_row.order_no,'revision',current_revision+1,
    'subtotal',invoice_subtotal,'totalAmount',total,'discountAmount',discount,'taxTotal',tax,
    'taxLines',p_financial->'taxLines','orderType',p_order_type,'tableId',p_table,'createdAt',order_row.created_at,
    'member',p_financial->'member','duplicate',false);
  insert into public.custom_restaurant_order_requests(tenant_id,branch_id,request_id,order_id,revision,request_payload,response)
    values(p_tenant,p_branch,p_request_id,target_order_id,current_revision+1,request_payload,response);
  return response;
end $$;
revoke all on function public.custom_restaurant_write_order_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,text,integer,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.custom_restaurant_write_order_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,text,integer,text,jsonb,jsonb) to service_role;
-- Atomically settle an uncertain request with the same shift/request lock
-- ordering as write_order. Never erase an order or a committed request.
create function public.custom_restaurant_abandon_request_v1(
  p_tenant uuid,p_branch uuid,p_shift uuid,p_actor uuid,p_request_id text
) returns text language plpgsql security invoker set search_path=pg_catalog,public,app,pg_temp set lock_timeout='5s' as $
declare prior public.custom_restaurant_order_requests%rowtype;
  abandoned public.custom_restaurant_abandoned_requests%rowtype;
begin
  if p_tenant is null or p_branch is null or p_shift is null or p_actor is null or
    coalesce(p_request_id,'') !~ '^[A-Za-z0-9_-]{8,128}
-- ambiguous HTTP response. A request ID is recoverable by its original actor.
create function public.custom_restaurant_read_order_v1(
  p_tenant uuid,p_branch uuid,p_shift uuid,p_actor uuid,p_order_id uuid,p_request_id text
) returns jsonb language sql stable security invoker set search_path=pg_catalog,public,pg_temp as $$
  select jsonb_build_object('orderId',o.id,'orderNo',o.order_no,'orderType',o.order_type,'tableId',o.table_id,
    'revision',s.revision,'subtotal',o.subtotal,'discountAmount',o.discount_amount,'taxTotal',o.tax_total,
    'grandTotal',o.grand_total,'taxLines',coalesce(o.metadata->'tax_lines','[]'::jsonb),'createdAt',o.created_at,
    'memberId',o.metadata->>'custom_restaurant_member_id',
    'member',case when o.metadata->>'custom_restaurant_member_id' is not null then
      jsonb_build_object('id',o.metadata->>'custom_restaurant_member_id','name',o.metadata->>'member_name',
      'phone',o.metadata->>'member_phone','code',o.metadata->>'member_code',
      'points',o.metadata->'member_points','stamps',o.metadata->'member_stamps') else null end,
    'items',coalesce((select jsonb_agg(jsonb_build_object('cartLineId',oi.id,'productId',oi.product_id,
      'name',oi.name,'quantity',oi.quantity,'note',coalesce(oi.metadata->>'custom_restaurant_note',oi.notes,''),'selection',oi.metadata->'custom_restaurant_selection',
      'expectedQuote',oi.metadata->'custom_restaurant_choice') order by oi.id)
      from public.order_items oi where oi.order_id=o.id and oi.tenant_id=o.tenant_id and oi.branch_id=o.branch_id
      and oi.quantity>0),'[]'::jsonb))
  from public.orders o join public.custom_restaurant_order_state s
    on s.order_id=o.id and s.tenant_id=o.tenant_id and s.branch_id=o.branch_id
  join public.shifts sh on sh.id=o.shift_id and sh.tenant_id=o.tenant_id and sh.branch_id=o.branch_id
  where o.tenant_id=p_tenant and o.branch_id=p_branch and o.shift_id=p_shift and o.status='queued'
    and sh.status='open' and (p_order_id is not null and p_request_id is null and o.id=p_order_id
      or p_order_id is null and p_request_id is not null and exists(select 1 from public.custom_restaurant_order_requests r
        where r.tenant_id=o.tenant_id and r.branch_id=o.branch_id and r.order_id=o.id and r.request_id=p_request_id
          and r.request_payload->>'actor'=p_actor::text and r.request_payload->>'shift'=p_shift::text))
    and exists(select 1 from public.custom_restaurant_writer_release_guard where version=1);
$$;
revoke all on function public.custom_restaurant_read_order_v1(uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.custom_restaurant_read_order_v1(uuid,uuid,uuid,uuid,uuid,text) to service_role;
commit;
 then raise exception 'RESTAURANT_INVALID_ORDER'; end if;
  if not exists(select 1 from public.custom_restaurant_writer_release_guard where version=1) or
    not app.custom_restaurant_scope_granted_v1(p_tenant,p_branch) then
    raise exception 'RESTAURANT_WRITER_NOT_AUTHORIZED'; end if;
  perform 1 from public.shifts s where s.id=p_shift and s.tenant_id=p_tenant and s.branch_id=p_branch
    and s.status='open' for share;
  if not found then raise exception 'RESTAURANT_SHIFT_CLOSED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('restaurant-request:'||p_tenant::text||':'||p_branch::text||':'||p_request_id,0));
  select * into prior from public.custom_restaurant_order_requests r
    where r.tenant_id=p_tenant and r.branch_id=p_branch and r.request_id=p_request_id;
  if found then
    if prior.request_payload->>'actor' is distinct from p_actor::text or
      prior.request_payload->>'shift' is distinct from p_shift::text then raise exception 'RESTAURANT_REQUEST_CONFLICT'; end if;
    return 'committed';
  end if;
  select * into abandoned from public.custom_restaurant_abandoned_requests a
    where a.tenant_id=p_tenant and a.branch_id=p_branch and a.request_id=p_request_id;
  if found then
    if abandoned.actor_id is distinct from p_actor or abandoned.shift_id is distinct from p_shift then
      raise exception 'RESTAURANT_REQUEST_CONFLICT'; end if;
  else
    insert into public.custom_restaurant_abandoned_requests(tenant_id,branch_id,request_id,shift_id,actor_id)
      values(p_tenant,p_branch,p_request_id,p_shift,p_actor);
  end if;
  return 'abandoned';
end $;
revoke all on function public.custom_restaurant_abandon_request_v1(uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.custom_restaurant_abandon_request_v1(uuid,uuid,uuid,uuid,text) to service_role;

-- Single snapshot for restoring the cashier cart or recovering after an
-- ambiguous HTTP response. A request ID is recoverable by its original actor.
create function public.custom_restaurant_read_order_v1(
  p_tenant uuid,p_branch uuid,p_shift uuid,p_actor uuid,p_order_id uuid,p_request_id text
) returns jsonb language sql stable security invoker set search_path=pg_catalog,public,pg_temp as $$
  select jsonb_build_object('orderId',o.id,'orderNo',o.order_no,'orderType',o.order_type,'tableId',o.table_id,
    'revision',s.revision,'subtotal',o.subtotal,'discountAmount',o.discount_amount,'taxTotal',o.tax_total,
    'grandTotal',o.grand_total,'taxLines',coalesce(o.metadata->'tax_lines','[]'::jsonb),'createdAt',o.created_at,
    'memberId',o.metadata->>'custom_restaurant_member_id',
    'member',case when o.metadata->>'custom_restaurant_member_id' is not null then
      jsonb_build_object('id',o.metadata->>'custom_restaurant_member_id','name',o.metadata->>'member_name',
      'phone',o.metadata->>'member_phone','code',o.metadata->>'member_code',
      'points',o.metadata->'member_points','stamps',o.metadata->'member_stamps') else null end,
    'items',coalesce((select jsonb_agg(jsonb_build_object('cartLineId',oi.id,'productId',oi.product_id,
      'name',oi.name,'quantity',oi.quantity,'note',coalesce(oi.metadata->>'custom_restaurant_note',oi.notes,''),'selection',oi.metadata->'custom_restaurant_selection',
      'expectedQuote',oi.metadata->'custom_restaurant_choice') order by oi.id)
      from public.order_items oi where oi.order_id=o.id and oi.tenant_id=o.tenant_id and oi.branch_id=o.branch_id
      and oi.quantity>0),'[]'::jsonb))
  from public.orders o join public.custom_restaurant_order_state s
    on s.order_id=o.id and s.tenant_id=o.tenant_id and s.branch_id=o.branch_id
  join public.shifts sh on sh.id=o.shift_id and sh.tenant_id=o.tenant_id and sh.branch_id=o.branch_id
  where o.tenant_id=p_tenant and o.branch_id=p_branch and o.shift_id=p_shift and o.status='queued'
    and sh.status='open' and (p_order_id is not null and p_request_id is null and o.id=p_order_id
      or p_order_id is null and p_request_id is not null and exists(select 1 from public.custom_restaurant_order_requests r
        where r.tenant_id=o.tenant_id and r.branch_id=o.branch_id and r.order_id=o.id and r.request_id=p_request_id
          and r.request_payload->>'actor'=p_actor::text and r.request_payload->>'shift'=p_shift::text))
    and exists(select 1 from public.custom_restaurant_writer_release_guard where version=1);
$$;
revoke all on function public.custom_restaurant_read_order_v1(uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.custom_restaurant_read_order_v1(uuid,uuid,uuid,uuid,uuid,text) to service_role;
commit;
