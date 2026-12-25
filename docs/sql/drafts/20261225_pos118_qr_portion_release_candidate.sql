-- POS118 scoped QR ingredient portions, reviewed release candidate.
begin;
-- REVIEW / DISPOSABLE POSTGRES ONLY. Not in supabase/migrations.
-- Pricing/ingredient snapshot building block; does not alter live QR RPC,
-- records, stock, privileges of existing functions, or print behavior.
-- Integration must atomically use this snapshot before kitchen/stock enqueue.
create or replace function app.pos118_qr_portion_snapshot(
  p_tenant uuid, p_branch uuid, p_product uuid, p_portions jsonb
) returns jsonb
language plpgsql stable
set search_path to 'pg_catalog','public','app'
as $body$
declare
  v_allowed constant uuid[] := array[
    'e14a2fee-37ca-465f-82c7-686ec7b362c6','f17d5446-abdf-4ad2-a64e-c02c4df7acc2',
    '59072ed3-c403-4dc2-918c-c9731633945e','350d37d3-f17b-452d-965a-d6503901bcec',
    '544ada52-15fb-492d-8ff2-2bd74fda6443','a9611df7-dd38-45e0-a763-9ee9d1ab328b',
    '2bb05d57-628a-4bb7-9e9e-69872dcef69a']::uuid[];
  v_products constant uuid[] := array[
    '3e1cb8af-4106-4922-8566-0f2f7637a35e','137ea7f3-88e6-48a2-a327-4e9187db3ac8',
    'f5635f3d-4a64-41c8-9f9b-b7198eaa6976','44932e7d-5c5e-44d2-a8d2-c610539b042f',
    '4a0df799-ce20-4b6d-87d2-733545b574c2','8ec4db72-dbd8-4546-bcc4-0bd03ed2dc84',
    'dc9da1b2-f2f3-43a1-b210-579cd5d8862f','4a938dae-8866-44ae-8fcb-e58a41ee353e']::uuid[];
  v_base numeric;
  v_extra numeric := 0;
  v_first uuid;
  v_extra_group uuid;
  v_primary uuid;
  v_option uuid;
  v_price numeric;
  v_item jsonb;
  v_id uuid;
  v_qty integer;
  v_count integer;
  v_total integer := 0;
  v_seen uuid[] := array[]::uuid[];
  v_options uuid[] := array[]::uuid[];
  v_notes text[] := array[]::text[];
  v_normalized jsonb := '[]'::jsonb;
  v_name text;
begin
  if p_tenant is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    or p_branch is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    or p_product is null or not (p_product = any(v_products)) then
    raise exception 'POS118_PORTION_SCOPE_MISMATCH';
  end if;
  if jsonb_typeof(p_portions) is distinct from 'array' then raise exception 'POS118_PORTION_INVALID'; end if;
  if jsonb_array_length(p_portions) not between 1 and 7 then raise exception 'POS118_PORTION_INVALID'; end if;

  select price into strict v_base from public.products
  where id=p_product and tenant_id=p_tenant and branch_id=p_branch and is_active and deleted_at is null;
  if v_base is null or v_base<0 or v_base<>round(v_base,2) then raise exception 'POS118_PORTION_PRICE_INVALID'; end if;
  if (select count(*) from public.recipes where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch) <> 7
    or (select count(distinct r.ingredient_id) from public.recipes r join public.ingredients i
      on i.id=r.ingredient_id and i.tenant_id=p_tenant and i.branch_id=p_branch
      where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
      and r.ingredient_id=any(v_allowed) and r.quantity_per_item=1
      and not coalesce(r.applies_when_takeaway_only,false) and i.base_unit='gram' and length(trim(i.name))>0) <> 7 then
    raise exception 'POS118_PORTION_RECIPE_CHANGED';
  end if;
  if (select count(*) from public.product_modifier_groups where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch and is_active) <> 2 then
    raise exception 'POS118_PORTION_GROUP_CHANGED';
  end if;
  select id into strict v_first from public.product_modifier_groups
    where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch and is_active
      and name='POS118_NOODLE_FIRST' and selection_type='single' and is_required and min_select=1 and max_select=1;
  select id into strict v_extra_group from public.product_modifier_groups
    where product_id=p_product and tenant_id=p_tenant and branch_id=p_branch and is_active
      and name='POS118_NOODLE_EXTRA' and selection_type='multiple' and not is_required and min_select=0 and max_select=7;

  -- First listed ingredient contributes the included portion, exactly as cashier.
  for v_item in select value from jsonb_array_elements(p_portions) loop
    if jsonb_typeof(v_item) is distinct from 'object'
       or jsonb_typeof(v_item->'quantity') is distinct from 'number'
       or coalesce(v_item->>'quantity','') !~ '^[1-9][0-9]?$'
       or coalesce(v_item->>'ingredient_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'POS118_PORTION_INVALID';
    end if;
    v_id := (v_item->>'ingredient_id')::uuid;
    v_qty := (v_item->>'quantity')::integer;
    v_total := v_total + v_qty;
    if not (v_id=any(v_allowed)) or v_id=any(v_seen) or v_total>24 then
      raise exception 'POS118_PORTION_INVALID';
    end if;
    v_seen := array_append(v_seen,v_id);
    v_normalized := v_normalized || jsonb_build_array(jsonb_build_object('ingredient_id',v_id,'quantity',v_qty));
    select trim(name) into strict v_name from public.ingredients where id=v_id and tenant_id=p_tenant and branch_id=p_branch;
    v_notes := array_append(v_notes, v_name || case when v_qty>1 then ' x'||v_qty::text else '' end);
    if v_primary is null then
      v_primary := v_id;
      select id,price_delta into strict v_option,v_price from public.product_modifier_options
        where group_id=v_first and tenant_id=p_tenant and branch_id=p_branch and is_active and name='POS118_FIRST:'||v_id::text;
      if v_price is distinct from 0
        or (select count(*) from public.product_modifier_option_ingredients where option_id=v_option and tenant_id=p_tenant and branch_id=p_branch)<>6
        or (select count(distinct ingredient_id) from public.product_modifier_option_ingredients where option_id=v_option and tenant_id=p_tenant and branch_id=p_branch
              and ingredient_id=any(v_allowed) and ingredient_id<>v_primary and quantity_delta_per_item=-1)<>6 then
        raise exception 'POS118_PORTION_STOCK_MISMATCH';
      end if;
      v_options := array_append(v_options,v_option);
    end if;
    v_count := v_qty - case when v_id=v_primary then 1 else 0 end;
    if v_count>0 then
      select id,price_delta into strict v_option,v_price from public.product_modifier_options
        where group_id=v_extra_group and tenant_id=p_tenant and branch_id=p_branch and is_active
          and name='POS118_EXTRA:'||v_id::text||':'||v_count::text;
      if v_price is null or v_price<0 or v_price<>round(v_price,2)
        or (select count(*) from public.product_modifier_option_ingredients where option_id=v_option and tenant_id=p_tenant and branch_id=p_branch)<>1
        or not exists(select 1 from public.product_modifier_option_ingredients where option_id=v_option and tenant_id=p_tenant and branch_id=p_branch
            and ingredient_id=v_id and quantity_delta_per_item=v_count) then
        raise exception 'POS118_PORTION_STOCK_MISMATCH';
      end if;
      v_options := array_append(v_options,v_option);
      v_extra := v_extra+v_price;
    end if;
  end loop;
  return jsonb_build_object('unit_price',v_base+v_extra,'extra_price',v_extra,'option_notes',array_to_string(v_notes,', '),
    'native_selection',jsonb_build_object('price_kind','regular','modifier_option_ids',to_jsonb(v_options)),
    'portions',v_normalized);
end
$body$;
revoke all on function app.pos118_qr_portion_snapshot(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
-- No public RPC or grants: only a later, reviewed transactional caller may use it.
-- REVIEW ONLY: not installed in production; derived from live QR transaction hash
-- 8797da88a8db8dd7b1d239d270ff0daf with scoped native pricing/stock and idempotency.
-- Requires the previously tested portion snapshot helper. No public RPC or grants.
CREATE OR REPLACE FUNCTION app.submit_pos118_qr_portion_order_draft_tx(p_qr_session_id uuid, p_request_id text, p_items jsonb, p_note text DEFAULT NULL::text, p_force_staff_confirm boolean DEFAULT true)
 RETURNS TABLE(submission_id uuid, order_id uuid, order_no text, table_id uuid, table_session_id uuid, subtotal numeric, tax_total numeric, grand_total numeric, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
 SET lock_timeout TO '5s'
AS $function$
#variable_conflict use_column
declare
  v_qr table_qr_sessions%rowtype;
  v_session table_bill_sessions%rowtype;
  v_shift_id uuid;
  v_order_id uuid;
  v_order_no text;
  v_submission_id uuid;
  v_new_subtotal numeric(12,2) := 0;
  v_order_subtotal numeric(12,2) := 0;
  v_discount numeric(12,2) := 0;
  v_tax_total numeric(12,2) := 0;
  v_grand_total numeric(12,2) := 0;
  v_tax_settings record;
  v_tax_line jsonb;
  v_tax_rate numeric(8,4);
  v_tax_amount numeric(12,2);
  v_tax_mode text;
  v_tax_lines jsonb := '[]'::jsonb;
  v_existing record;
  v_item_count integer;
  v_input jsonb;
  v_line record;
  v_old record;
  v_stock record;
  v_product uuid;
  v_snapshot jsonb;
  v_quantity integer;
  v_line_id text;
  v_options_text text;
  v_notes text;
  v_unit_price numeric;
  v_allow_negative boolean:=false;
  v_add_ids uuid[]:=array[]::uuid[];
  v_new_ids uuid[]:=array[]::uuid[];
  v_new_key text;
  v_new_action text;
  v_route_kitchen boolean:=true;
  v_id uuid;
  v_lines jsonb:='[]'::jsonb;
  v_new_lines jsonb:='[]'::jsonb;
  v_noodle_ids constant uuid[]:=array['3e1cb8af-4106-4922-8566-0f2f7637a35e','137ea7f3-88e6-48a2-a327-4e9187db3ac8','f5635f3d-4a64-41c8-9f9b-b7198eaa6976','44932e7d-5c5e-44d2-a8d2-c610539b042f','4a0df799-ce20-4b6d-87d2-733545b574c2','8ec4db72-dbd8-4546-bcc4-0bd03ed2dc84','dc9da1b2-f2f3-43a1-b210-579cd5d8862f','4a938dae-8866-44ae-8fcb-e58a41ee353e']::uuid[];
begin
  if nullif(trim(p_request_id), '') is null then
    raise exception 'REQUEST_ID_REQUIRED';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'ITEMS_REQUIRED';
  end if;
  v_item_count := jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > 50 then
    raise exception 'INVALID_ITEM_COUNT';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_items) value
    where value ? 'selected_ingredient_ids'
      and jsonb_typeof(value->'selected_ingredient_ids') <> 'array'
  ) then
    raise exception 'INVALID_CUSTOMER_INGREDIENT_SELECTION';
  end if;

  select *
  into v_qr
  from table_qr_sessions
  where id = p_qr_session_id
  for update;

  if not found then
    raise exception 'QR_SESSION_NOT_FOUND';
  end if;
  if v_qr.tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    or v_qr.branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
    raise exception 'POS118_PORTION_SCOPE_MISMATCH';
  end if;
  -- A direct customer order respects the current auto-send setting; a staff
  -- confirmation deliberately routes exact lines independently of auto-send.
  if not p_force_staff_confirm then
    select case coalesce(s.table_qr_kitchen_auto_send_override,'inherit') when 'force_on' then true when 'force_off' then false
      else coalesce(s.table_qr_kitchen_auto_send_enabled,true) end into v_route_kitchen
    from public.tenant_pos_notification_settings s where s.tenant_id=v_qr.tenant_id and s.branch_id=v_qr.branch_id;
    v_route_kitchen:=coalesce(v_route_kitchen,true);
  end if;
  -- Serialize with existing rate admin; no changes to shared rate trigger.
  perform pg_advisory_xact_lock_shared(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0));
  if v_qr.status <> 'active' or v_qr.expires_at <= now() then
    if v_qr.status = 'active' and v_qr.expires_at <= now() then
      update table_qr_sessions set status = 'expired' where id = v_qr.id;
    end if;
    raise exception 'QR_SESSION_EXPIRED';
  end if;

  select *
  into v_existing
  from table_qr_orders
  where qr_session_id = v_qr.id
    and request_id = trim(p_request_id)
  limit 1;

  if found then
    if v_existing.order_id is null or v_existing.payload->'items' is distinct from p_items or
      v_existing.payload->>'note' is distinct from nullif(trim(coalesce(p_note,'')),'') then
      raise exception 'POS118_PORTION_REQUEST_CONFLICT';
    end if;
    select o.order_no, o.subtotal, coalesce(o.tax_total, 0), coalesce(o.grand_total, o.total_amount)
    into v_order_no, v_order_subtotal, v_tax_total, v_grand_total
    from orders o
    where o.id = v_existing.order_id;

    return query
    select
      v_existing.id,
      v_existing.order_id,
      v_order_no,
      v_existing.table_id,
      v_existing.table_session_id,
      v_order_subtotal,
      v_tax_total,
      v_grand_total,
      true;
    return;
  end if;

  select *
  into v_session
  from table_bill_sessions
  where id = v_qr.table_session_id
    and tenant_id = v_qr.tenant_id
    and branch_id = v_qr.branch_id
    and table_id = v_qr.table_id
  for update;

  if not found
     or v_session.status not in ('open', 'ordering')
     or v_session.closed_at is not null then
    raise exception 'TABLE_SESSION_CLOSED';
  end if;

  if not exists (
    select 1
    from dining_tables dt
    where dt.id = v_qr.table_id
      and dt.tenant_id = v_qr.tenant_id
      and dt.branch_id = v_qr.branch_id
      and dt.is_active = true
      and dt.status in ('occupied', 'ordering')
  ) then
    raise exception 'TABLE_NOT_AVAILABLE';
  end if;

  select s.id
  into v_shift_id
  from shifts s
  where s.tenant_id = v_qr.tenant_id
    and s.branch_id = v_qr.branch_id
    and s.status = 'open'
  order by s.opened_at desc
  limit 1;

  if v_shift_id is null then
    raise exception 'SHIFT_NOT_OPEN';
  end if;

  v_order_id := v_session.order_id;
  if v_order_id is not null then
    select o.order_no, coalesce(o.discount_amount, 0)
    into v_order_no, v_discount
    from orders o
    where o.id = v_order_id
      and o.tenant_id = v_qr.tenant_id
      and o.branch_id = v_qr.branch_id
      and o.table_id = v_qr.table_id
      and o.status = 'queued'
      and coalesce(o.paid_total,0)=0 and coalesce(o.gp_amount,0)=0
    for update;
    if not found then
      raise exception 'ORDER_NOT_UPDATABLE';
    end if;
  else
    v_order_id := gen_random_uuid();
    v_order_no := format(
      'DIN-QR-%s-%s',
      to_char(now(), 'YYYYMMDDHH24MISS'),
      upper(substr(replace(v_order_id::text, '-', ''), 1, 6))
    );
    insert into orders (
      id, tenant_id, branch_id, shift_id, order_no, order_type, channel,
      table_id, subtotal, discount_amount, gp_amount, total_amount,
      tax_total, grand_total, metadata, status, created_by
    )
    values (
      v_order_id, v_qr.tenant_id, v_qr.branch_id, v_shift_id, v_order_no,
      'dine_in', 'table_qr', v_qr.table_id, 0, 0, 0, 0, 0, 0,
      jsonb_build_object('tax_lines', '[]'::jsonb, 'source', 'table_qr'),
      'queued', v_session.opened_by
    );
  end if;

  -- Do not retrofit old legacy noodle lines in an open bill. Their ingredient
  -- quantities were not recorded in native snapshots; finish those bills on
  -- the previous path before enabling this scoped feature.
  if exists(select 1 from public.order_items oi where oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id
    and oi.order_id=v_order_id and oi.quantity>0 and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
    and not (oi.metadata ? 'native_selection')) then
    raise exception 'POS118_PORTION_LEGACY_BILL_REQUIRES_CLOSE';
  end if;
  v_item_count:=0;
  for v_input in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_input) is distinct from 'object'
      or coalesce(v_input->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(v_input->'quantity') is distinct from 'number'
      or coalesce(v_input->>'quantity','') !~ '^[1-9][0-9]?$'
      or jsonb_typeof(v_input->'quoted_unit_price') is distinct from 'number'
      or nullif(trim(coalesce(v_input->>'note','')),'') is not null then
      raise exception 'POS118_PORTION_INVALID';
    end if;
    v_product:=(v_input->>'product_id')::uuid;
    v_quantity:=(v_input->>'quantity')::integer;
    v_item_count:=v_item_count+v_quantity;
    if v_item_count> 99 then raise exception 'POS118_PORTION_INVALID'; end if;
    if v_product=any(v_noodle_ids) then
      v_snapshot:=app.pos118_qr_portion_snapshot(v_qr.tenant_id,v_qr.branch_id,v_product,v_input->'ingredient_portions');
      v_notes:=v_snapshot->>'option_notes';
      v_unit_price:=(v_snapshot->>'unit_price')::numeric;
    else
      -- Plain menu items must have no unhandled modifier groups. Do not
      -- silently drop a choice on non-noodle products.
      if v_input ? 'ingredient_portions' or
        coalesce(v_input->'selected_ingredient_ids','[]'::jsonb)<>'[]'::jsonb or
        exists(select 1 from public.product_modifier_groups g where g.tenant_id=v_qr.tenant_id
        and g.branch_id=v_qr.branch_id and g.product_id=v_product and g.is_active) then
        raise exception 'POS118_PORTION_INVALID';
      end if;
      select p.price into strict v_unit_price from public.products p where p.tenant_id=v_qr.tenant_id
        and p.branch_id=v_qr.branch_id and p.id=v_product and p.is_active and p.deleted_at is null;
      v_notes:=null;
      v_snapshot:=jsonb_build_object('native_selection',jsonb_build_object('price_kind','regular','modifier_option_ids','[]'::jsonb));
    end if;
    if (v_input->>'quoted_unit_price')::numeric is distinct from v_unit_price then
      raise exception 'POS118_PORTION_PRICE_CHANGED';
    end if;
    -- Same canonical identity as the cashier's mapPos118ExistingChoices:
    -- JSON.stringify([product_id, "regular", option IDs, notes or ""]).
    select '['||coalesce(string_agg(to_json(e.value)::text,',' order by e.ordinality),'')||']'
      into v_options_text
      from jsonb_array_elements_text(v_snapshot->'native_selection'->'modifier_option_ids') with ordinality e(value,ordinality);
    v_line_id:='pos118-choice:'||encode(sha256(convert_to('['||to_json(v_product::text)::text||',"regular",'||
      v_options_text||','||to_json(coalesce(v_notes,''))::text||']','UTF8')),'hex');
    v_lines:=v_lines||jsonb_build_array(jsonb_build_object('product_id',v_product,'quantity',v_quantity,
      'unit_price',v_unit_price,'notes',v_notes,'native_selection',(v_snapshot->'native_selection')||
      jsonb_build_object('cart_line_id',v_line_id,'note',null)));
  end loop;
  -- Normalize identical variants. Count of bowls and per-bowl portions stay independent.
  for v_line in select (value->>'product_id')::uuid product_id, sum((value->>'quantity')::integer)::integer quantity,
      (value->>'unit_price')::numeric unit_price, value->>'notes' notes, value->'native_selection' native_selection
    from jsonb_array_elements(v_lines) group by 1,3,4,5
  loop
    select oi.id,oi.quantity,oi.unit_price,oi.notes into v_old from public.order_items oi
      where oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id and oi.order_id=v_order_id
      and oi.product_id=v_line.product_id and oi.quantity>0
      and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
      and oi.metadata->'native_selection'->>'cart_line_id'=v_line.native_selection->>'cart_line_id';
    if found then
      if v_old.unit_price is distinct from v_line.unit_price or v_old.notes is distinct from v_line.notes or
          v_old.quantity+v_line.quantity>999 or (select count(*) from public.order_items oi
          where oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id and oi.order_id=v_order_id
          and oi.quantity>0 and oi.metadata->'native_selection'->>'cart_line_id'=v_line.native_selection->>'cart_line_id')<>1 then
        raise exception 'POS118_PORTION_LINE_CONFLICT';
      end if;
      update public.order_items oi set quantity=oi.quantity+v_line.quantity,
        line_total=round((oi.quantity+v_line.quantity)*oi.unit_price,2),
        metadata=oi.metadata||jsonb_build_object('kitchen_delta_quantity',v_line.quantity,'kitchen_delta_kind','add')
      where oi.id=v_old.id and oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id;
      v_add_ids:=array_append(v_add_ids,v_old.id);
    else
      v_new_lines:=v_new_lines||jsonb_build_array(jsonb_build_object('product_id',v_line.product_id,
        'quantity',v_line.quantity,'unit_price',v_line.unit_price,'notes',v_line.notes,'native_selection',v_line.native_selection));
    end if;
    v_new_subtotal:=v_new_subtotal+round(v_line.unit_price*v_line.quantity,2);
  end loop;
  -- Keep the live statement-level routing trigger's batching: one INSERT
  -- statement for all new variants, rather than one kitchen statement per item.
  if jsonb_array_length(v_new_lines)>0 then
    with inserted as (insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,metadata)
    select v_qr.tenant_id,v_qr.branch_id,v_order_id,(value->>'product_id')::uuid,(value->>'quantity')::numeric,
      (value->>'unit_price')::numeric,round((value->>'unit_price')::numeric*(value->>'quantity')::numeric,2),
      value->>'notes',jsonb_build_object('native_selection',value->'native_selection','source','table_qr_pos118')
    from jsonb_array_elements(v_new_lines) returning id)
    select array_agg(id order by id),md5(string_agg(id::text,',' order by id)) into v_new_ids,v_new_key from inserted;
    -- Staff confirmation must route these exact new lines even when the
    -- existing table-QR auto-send switch is disabled. Reuse the statement
    -- trigger's exact per-item event key so auto-send ON cannot duplicate.
    select case when exists(select 1 from public.order_items oi
      where oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id and oi.order_id=v_order_id
        and not(oi.id=any(v_new_ids))) then 'add' else 'new' end into v_new_action;
    if v_route_kitchen then
      perform * from app.enqueue_kitchen_order(v_qr.tenant_id,v_qr.branch_id,v_order_id,
        'order:'||v_order_id::text||':items:'||v_new_key,v_new_action,v_new_ids);
    end if;
  end if;
  if cardinality(v_add_ids)>0 then
    -- Unique request identity permits two legitimate identical adds, but replay
    -- of the same request is handled before any stock or kitchen mutations.
    if v_route_kitchen then
      perform * from app.enqueue_kitchen_order(v_qr.tenant_id,v_qr.branch_id,v_order_id,
        'order:'||v_order_id::text||':pos118-qr:add:'||md5(v_qr.id::text||':'||trim(p_request_id)),'add',v_add_ids);
    end if;
    update public.order_items oi set metadata=oi.metadata-'kitchen_delta_quantity'-'kitchen_delta_kind'
      where oi.tenant_id=v_qr.tenant_id and oi.branch_id=v_qr.branch_id and oi.order_id=v_order_id and oi.id=any(v_add_ids);
  end if;

  -- Match the existing native dine-in ledger reconciliation. Entire transaction,
  -- including kitchen trigger inserts, rolls back if any stock update fails.
  select coalesce(s.allow_negative_stock,false) into v_allow_negative from public.branch_inventory_settings s
    where s.tenant_id=v_qr.tenant_id and s.branch_id=v_qr.branch_id limit 1;
  for v_stock in
    with desired as (select * from app.current_order_ingredient_requirements(v_qr.tenant_id,v_qr.branch_id,v_order_id,'dine_in'::public.order_type)),
      already as (select sm.ingredient_id,(-sum(sm.quantity_delta))::bigint qty from public.stock_movements sm
        where sm.tenant_id=v_qr.tenant_id and sm.branch_id=v_qr.branch_id and sm.ref_table='orders' and sm.ref_id=v_order_id
        and sm.movement_type in ('sale_deduction','sale_void_restore') group by sm.ingredient_id)
    select coalesce(d.ingredient_id,old.ingredient_id) ingredient_id,
      coalesce(d.required_qty_grams,0)-coalesce(old.qty,0) delta
    from desired d full join already old on old.ingredient_id=d.ingredient_id
    where coalesce(d.required_qty_grams,0)<>coalesce(old.qty,0)
    order by coalesce(d.ingredient_id,old.ingredient_id)
  loop
    update public.ingredients i set quantity_on_hand=round(i.quantity_on_hand-v_stock.delta,0)
      where i.tenant_id=v_qr.tenant_id and i.branch_id=v_qr.branch_id and i.id=v_stock.ingredient_id
      and (v_stock.delta<=0 or coalesce(v_allow_negative,false) or i.quantity_on_hand>=v_stock.delta);
    if not found then raise exception 'INSUFFICIENT_STOCK:%',v_stock.ingredient_id; end if;
    insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id)
    values(v_qr.tenant_id,v_qr.branch_id,v_stock.ingredient_id,
      case when v_stock.delta>0 then 'sale_deduction'::public.stock_movement_type else 'sale_void_restore'::public.stock_movement_type end,
      -v_stock.delta,'POS118 QR portion reconciliation','orders',v_order_id,v_session.opened_by,null);
  end loop;

  select round(coalesce(sum(oi.line_total), 0), 2)
  into v_order_subtotal
  from order_items oi
  where oi.tenant_id = v_qr.tenant_id
    and oi.branch_id = v_qr.branch_id
    and oi.order_id = v_order_id;

  select t.is_enabled, t.settings
  into v_tax_settings
  from tenant_tax_settings t
  where t.tenant_id = v_qr.tenant_id
    and t.branch_id = v_qr.branch_id
  limit 1;

  if found and v_tax_settings.is_enabled = true then
    for v_tax_line in
      select value
      from jsonb_array_elements(coalesce(v_tax_settings.settings->'lines', '[]'::jsonb))
    loop
      if coalesce((v_tax_line->>'is_active')::boolean, true) = true then
        v_tax_rate := greatest(coalesce(nullif(v_tax_line->>'rate_pct', '')::numeric, 0), 0);
        if v_tax_rate > 0 then
          v_tax_mode := coalesce(v_tax_line->>'mode', 'add_to_bill');
          v_tax_amount := round(greatest(v_order_subtotal - v_discount, 0) * (v_tax_rate / 100), 2);
          if v_tax_mode = 'deduct_from_bill' then
            v_tax_amount := -v_tax_amount;
          end if;
          v_tax_total := v_tax_total + v_tax_amount;
          v_tax_lines := v_tax_lines || jsonb_build_array(jsonb_build_object(
            'id', coalesce(v_tax_line->>'id', gen_random_uuid()::text),
            'label', coalesce(v_tax_line->>'label', 'Tax'),
            'rate_pct', v_tax_rate,
            'mode', v_tax_mode,
            'amount', v_tax_amount
          ));
        end if;
      end if;
    end loop;
  end if;

  v_tax_total := round(v_tax_total, 2);
  v_grand_total := round(greatest(v_order_subtotal - v_discount + v_tax_total, 0), 2);

  update orders
  set shift_id = v_shift_id,
      subtotal = v_order_subtotal,
      total_amount = v_grand_total,
      tax_total = v_tax_total,
      grand_total = v_grand_total,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'tax_lines', v_tax_lines,
        'last_table_qr_order_at', now(),
        'pos118_qr_portion_contract', 'pos118_v1'
      )
  where id = v_order_id
    and tenant_id = v_qr.tenant_id
    and branch_id = v_qr.branch_id;

  update table_bill_sessions
  set order_id = v_order_id,
      status = 'ordering',
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'last_order_id', v_order_id,
        'last_order_no', v_order_no,
        'last_table_qr_order_at', now()
      )
  where id = v_session.id
    and tenant_id=v_qr.tenant_id and branch_id=v_qr.branch_id;

  update dining_tables
  set status = 'ordering'
  where id = v_qr.table_id
    and tenant_id = v_qr.tenant_id
    and branch_id = v_qr.branch_id;

  v_submission_id := gen_random_uuid();
  insert into table_qr_orders (
    id, tenant_id, branch_id, table_id, table_session_id, qr_session_id,
    order_id, request_id, item_count, subtotal, payload
  )
  values (
    v_submission_id,
    v_qr.tenant_id,
    v_qr.branch_id,
    v_qr.table_id,
    v_session.id,
    v_qr.id,
    v_order_id,
    trim(p_request_id),
    v_item_count,
    v_new_subtotal,
    jsonb_build_object('items', p_items, 'note', nullif(trim(coalesce(p_note, '')), ''))
  );

  return query
  select
    v_submission_id,
    v_order_id,
    v_order_no,
    v_qr.table_id,
    v_session.id,
    v_order_subtotal,
    v_tax_total,
    v_grand_total,
    false;
end;
$function$
;
revoke all on function app.submit_pos118_qr_portion_order_draft_tx(uuid,text,jsonb,text,boolean) from public,anon,authenticated;
-- Review only. No live installation until manual-review, payment, cancellation,
-- stock, and native/physical print regression passes.
create or replace function public.pos118_quote_qr_portions(p_tenant_id uuid,p_branch_id uuid,p_items jsonb)
returns jsonb language plpgsql security definer set search_path to pg_catalog,public,app as $$
declare v_item jsonb; v_product uuid; v_price numeric; v_snap jsonb; v_label text; v_out jsonb:='[]'; v_count integer:=0;
begin
 if p_tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid or p_branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid then raise exception 'POS118_PORTION_SCOPE_MISMATCH'; end if;
 if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 50 then raise exception 'POS118_PORTION_INVALID'; end if;
 perform pg_advisory_xact_lock_shared(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0));
 for v_item in select value from jsonb_array_elements(p_items) loop
   v_product:=(v_item->>'product_id')::uuid;
   if jsonb_typeof(v_item->'quantity') is distinct from 'number' or coalesce(v_item->>'quantity','') !~ '^[1-9][0-9]?$'
      or jsonb_typeof(v_item->'quoted_unit_price') is distinct from 'number' then raise exception 'POS118_PORTION_INVALID'; end if;
   v_count:=v_count+(v_item->>'quantity')::integer;
   if v_count>99 then raise exception 'POS118_PORTION_INVALID'; end if;
   v_label:=null;
   if v_item ? 'ingredient_portions' then
      v_snap:=app.pos118_qr_portion_snapshot(p_tenant_id,p_branch_id,v_product,v_item->'ingredient_portions');
      v_price:=(v_snap->>'unit_price')::numeric; v_label:=v_snap->>'option_notes';
   else
      if exists(select 1 from public.product_modifier_groups g where g.tenant_id=p_tenant_id and g.branch_id=p_branch_id and g.product_id=v_product and g.is_active) then raise exception 'POS118_PORTION_INVALID'; end if;
      select price into strict v_price from public.products where tenant_id=p_tenant_id and branch_id=p_branch_id and id=v_product and is_active and deleted_at is null;
   end if;
   if v_price is distinct from (v_item->>'quoted_unit_price')::numeric then raise exception 'POS118_PORTION_PRICE_CHANGED'; end if;
   v_out:=v_out||jsonb_build_array(jsonb_build_object('unit_price',v_price,'label',v_label));
 end loop;
 return v_out;
end; $$;
revoke all on function public.pos118_quote_qr_portions(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.pos118_quote_qr_portions(uuid,uuid,jsonb) to service_role;

-- Only called by the authenticated staff route. Review row, order/stock and
-- terminal review state commit together; no externally visible claim.
create or replace function public.pos118_accept_qr_portions_tx(p_qr_session_id uuid,p_request_id text,p_items jsonb,p_note text,p_review_submission_id uuid,p_tenant_id uuid,p_branch_id uuid,p_actor_user_id uuid)
returns table(submission_id uuid, order_id uuid, order_no text, table_id uuid, table_session_id uuid, subtotal numeric,tax_total numeric,grand_total numeric,duplicate_request boolean,review_status text)
language plpgsql security definer set search_path to pg_catalog,public,app set lock_timeout to '5s' as $$
#variable_conflict use_column
declare v_review record; v_result record; v_status text;
begin
 if p_tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid or p_branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid or p_actor_user_id is null then raise exception 'POS118_PORTION_SCOPE_MISMATCH'; end if;
 select * into strict v_review from public.table_qr_orders r where r.id=p_review_submission_id and r.qr_session_id=p_qr_session_id
   and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
   and r.payload->>'portion_contract'='pos118_v1' for update;
 if p_request_id is distinct from left('pos-qr-review-'||p_review_submission_id::text||'-accept:kitchen-confirm:'||p_review_submission_id::text,120)
    or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)<1
    or jsonb_typeof(v_review.payload->'items') is distinct from 'array'
    or nullif(trim(coalesce(p_note,'')),'') is distinct from nullif(trim(coalesce(v_review.payload->>'note','')),'')
    or exists (select 1 from (select value,count(*) n from jsonb_array_elements(p_items) group by value) requested
      where requested.n > (select count(*) from jsonb_array_elements(v_review.payload->'items') existing(value) where existing.value-'note'=requested.value)) then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
 if v_review.review_status in ('accepted','partially_accepted') then
    if v_review.order_id is null or v_review.kitchen_submission_id is null or v_review.payload->'accepted_portion_items' is distinct from p_items then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
    select * into strict v_result from app.submit_pos118_qr_portion_order_draft_tx(p_qr_session_id,p_request_id,p_items,p_note);
    if not v_result.duplicate_request or v_result.order_id is distinct from v_review.order_id or v_result.submission_id is distinct from v_review.kitchen_submission_id then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
    return query select v_result.submission_id,v_result.order_id,v_result.order_no,v_result.table_id,v_result.table_session_id,v_result.subtotal,v_result.tax_total,v_result.grand_total,true,v_review.review_status::text;
    return;
 end if;
 if v_review.review_status is distinct from 'pending_pos_review' or v_review.order_id is not null then raise exception 'POS118_PORTION_REVIEW_NOT_PENDING'; end if;
 select * into strict v_result from app.submit_pos118_qr_portion_order_draft_tx(p_qr_session_id,p_request_id,p_items,p_note);
 if v_result.order_id is null or v_result.submission_id is null or v_result.table_id is distinct from v_review.table_id or v_result.table_session_id is distinct from v_review.table_session_id then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
 v_status:=case when jsonb_array_length(p_items)=jsonb_array_length(v_review.payload->'items') then 'accepted' else 'partially_accepted' end;
 update public.table_qr_orders r set order_id=v_result.order_id,review_status=v_status,kitchen_submission_id=v_result.submission_id,
    reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),
    payload=r.payload||jsonb_build_object('accepted_portion_items',p_items,'review_status',v_status,'kitchen_status','sent_after_staff_confirmation')
   where r.id=p_review_submission_id and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.review_status='pending_pos_review';
 if not found then raise exception 'POS118_PORTION_REVIEW_CHANGED'; end if;
 return query select v_result.submission_id,v_result.order_id,v_result.order_no,v_result.table_id,v_result.table_session_id,v_result.subtotal,v_result.tax_total,v_result.grand_total,v_result.duplicate_request,v_status;
end; $$;
revoke all on function public.pos118_accept_qr_portions_tx(uuid,text,jsonb,text,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.pos118_accept_qr_portions_tx(uuid,text,jsonb,text,uuid,uuid,uuid,uuid) to service_role;
-- Direct QR checkout is the currently configured POS118 path (cashier review off).
-- Server-only; the database checks the actual persisted policy and QR scope.
create or replace function public.pos118_submit_qr_portions_tx(p_qr_session_id uuid,p_request_id text,p_items jsonb,p_note text)
returns table(submission_id uuid,order_id uuid,order_no text,table_id uuid,table_session_id uuid,subtotal numeric,tax_total numeric,grand_total numeric,duplicate_request boolean)
language plpgsql security definer set search_path to pg_catalog,public,app set lock_timeout to '5s' as $$
declare v_policy boolean;
begin
  if not exists(select 1 from public.table_qr_sessions q where q.id=p_qr_session_id and q.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and q.branch_id='98845064-c288-42ad-bf7c-80185e40c90b') then raise exception 'POS118_PORTION_SCOPE_MISMATCH'; end if;
  if p_request_id like 'pos-qr-review-%' then raise exception 'POS118_PORTION_REQUEST_CONFLICT'; end if;
  select table_qr_cashier_review_required into v_policy from public.tenant_pos_notification_settings
    where tenant_id='81c69db0-930a-4312-9319-80fcf61b4449' and branch_id='98845064-c288-42ad-bf7c-80185e40c90b' for share;
  if v_policy is distinct from false then raise exception 'POS118_PORTION_REVIEW_REQUIRED'; end if;
  return query select * from app.submit_pos118_qr_portion_order_draft_tx(p_qr_session_id,p_request_id,p_items,p_note,false);
end; $$;
revoke all on function public.pos118_submit_qr_portions_tx(uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.pos118_submit_qr_portions_tx(uuid,text,jsonb,text) to service_role;
-- REVIEW ONLY: scoped QR portion orders must restore the NET movement ledger.
-- No release until full payment, void approval, mixed basket, print and regression gates.
do $$ begin
  if md5(pg_get_functiondef('app.void_order_and_restore_stock_tx(uuid,uuid,uuid,uuid,text,boolean)'::regprocedure)) is distinct from '83b8d20979046817941f4d0555fbaa2e' then raise exception 'POS118_VOID_BASELINE_CHANGED'; end if;
end $$;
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
  v_pos118_portion boolean := false;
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
  v_pos118_portion := p_tenant_id = '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    and p_branch_id = '98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    and coalesce(v_order.metadata->>'pos118_qr_portion_contract','') = 'pos118_v1';

  FOR rec IN
    SELECT sm.ingredient_id,
           round(sum(-sm.quantity_delta), 0)::numeric AS restore_qty
      FROM public.stock_movements sm
     WHERE sm.tenant_id = p_tenant_id
       AND sm.branch_id = p_branch_id
       AND sm.ref_table = 'orders'
       AND sm.ref_id = p_order_id
       AND ((v_pos118_portion AND sm.movement_type IN ('sale_deduction','sale_void_restore'))
            OR (NOT v_pos118_portion AND sm.movement_type = 'sale_deduction' AND sm.quantity_delta < 0))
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
commit;
