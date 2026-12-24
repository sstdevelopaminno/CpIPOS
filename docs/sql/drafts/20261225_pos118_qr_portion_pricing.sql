-- REVIEW / DISPOSABLE POSTGRES ONLY. Not in supabase/migrations.
-- Pricing/ingredient snapshot building block; does not alter live QR RPC,
-- records, stock, privileges of existing functions, or print behavior.
-- Integration must atomically use this snapshot before kitchen/stock enqueue.
begin;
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
commit;
