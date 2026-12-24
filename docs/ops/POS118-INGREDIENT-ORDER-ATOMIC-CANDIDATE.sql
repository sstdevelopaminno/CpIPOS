-- SOURCE-ONLY candidate. DO NOT APPLY to production. Requires the separate
-- ingredient-rate candidate; exact canonical function provenance below.
begin;

-- Private transaction-scoped capabilities. Never exposed to anon/authenticated.
-- Rows exist only inside the atomic order RPC and are deleted before commit.
create table app.pos118_portion_order_context_v1(
  tx_id bigint primary key,
  tenant_id uuid not null check (tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'),
  branch_id uuid not null check (branch_id='98845064-c288-42ad-bf7c-80185e40c90b'),
  table_id uuid not null,
  order_id uuid,
  request_id text not null
);
create table app.pos118_portion_line_permit_v1(
  tx_id bigint not null references app.pos118_portion_order_context_v1(tx_id) on delete cascade,
  line_id uuid not null,
  item_id uuid,
  product_id uuid not null,
  quantity numeric not null,
  unit_price numeric not null,
  notes text,
  snapshot jsonb not null,
  primary key(tx_id,line_id)
);
-- Mark only orders created by this contract. Never enroll older merchant bills.
create table app.pos118_portion_order_v1(
  order_id uuid primary key references public.orders(id) on delete restrict,
  tenant_id uuid not null check (tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'),
  branch_id uuid not null check (branch_id='98845064-c288-42ad-bf7c-80185e40c90b'),
  table_id uuid not null,
  revision integer not null check (revision>0)
);
create table app.pos118_portion_request_v1(
  tenant_id uuid not null check (tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'),
  branch_id uuid not null check (branch_id='98845064-c288-42ad-bf7c-80185e40c90b'),
  request_id text not null,
  actor_id uuid not null,
  payload jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key(tenant_id,branch_id,request_id)
);
alter table app.pos118_portion_order_context_v1 enable row level security;
alter table app.pos118_portion_line_permit_v1 enable row level security;
alter table app.pos118_portion_order_v1 enable row level security;
alter table app.pos118_portion_request_v1 enable row level security;
revoke all on app.pos118_portion_order_context_v1,app.pos118_portion_line_permit_v1,
  app.pos118_portion_order_v1,app.pos118_portion_request_v1 from public,anon,authenticated,service_role;
grant select,insert,delete on app.pos118_portion_order_context_v1,app.pos118_portion_line_permit_v1 to service_role;
grant select,insert,update on app.pos118_portion_order_v1 to service_role;
grant select,insert on app.pos118_portion_request_v1 to service_role;

-- Called by the existing price trigger only for the new immutable metadata key.
-- A client cannot authorize a price through notes, metadata, or an ordinary RPC.
create function app.pos118_consume_portion_line_permit_v1(p_item public.order_items)
returns void language plpgsql security invoker set search_path='' as $$
declare v_snapshot jsonb := p_item.metadata->'pos118_portion_snapshot';
begin
  if p_item.tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    or p_item.branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    or jsonb_typeof(v_snapshot) is distinct from 'object'
    or p_item.quantity is null or p_item.quantity<0 or p_item.quantity<>trunc(p_item.quantity)
    or p_item.unit_price is null or p_item.unit_price<0
  then raise exception 'PORTION_WRITE_FORBIDDEN'; end if;
  delete from app.pos118_portion_line_permit_v1 p
    using app.pos118_portion_order_context_v1 c, public.orders o
    where p.tx_id=txid_current() and c.tx_id=p.tx_id
      and c.tenant_id=p_item.tenant_id and c.branch_id=p_item.branch_id
      and o.id=p_item.order_id and o.tenant_id=c.tenant_id and o.branch_id=c.branch_id
      and o.table_id=c.table_id and o.order_type='dine_in' and o.channel='storefront' and o.status='queued'
      and ((c.order_id is null and o.request_id=c.request_id) or c.order_id=o.id)
      and p.line_id::text=v_snapshot->>'lineId' and p.product_id=p_item.product_id
      and (p.item_id is null or p.item_id=p_item.id)
      and p.quantity=p_item.quantity and p.unit_price=p_item.unit_price
      and p.notes is not distinct from p_item.notes and p.snapshot=v_snapshot;
  if not found then raise exception 'PORTION_WRITE_FORBIDDEN'; end if;
end;
$$;

-- Metadata-only writes from legitimate kitchen code may add/remove its own keys;
-- the immutable portion snapshot and notes cannot be changed or removed.
create function app.pos118_guard_portion_line_identity_v1()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='INSERT' then
    if new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
      and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
      and not (coalesce(new.metadata,'{}'::jsonb) ? 'pos118_portion_snapshot')
      and exists(select 1 from app.pos118_portion_order_v1 x where x.order_id=new.order_id
        and x.tenant_id=new.tenant_id and x.branch_id=new.branch_id)
    then raise exception 'PORTION_ORDER_REQUIRES_SCOPED_WRITE'; end if;
    return new;
  elsif tg_op='DELETE' then
    if coalesce(old.metadata,'{}'::jsonb) ? 'pos118_portion_snapshot'
    then raise exception 'PORTION_ORDER_REQUIRES_SCOPED_WRITE'; end if;
    return old;
  end if;
  if (old.metadata->'pos118_portion_snapshot') is distinct from (new.metadata->'pos118_portion_snapshot')
    or ((coalesce(old.metadata,'{}'::jsonb) ? 'pos118_portion_snapshot') and
      (new.notes is distinct from old.notes or new.product_id is distinct from old.product_id
        or new.order_id is distinct from old.order_id or new.tenant_id is distinct from old.tenant_id
        or new.branch_id is distinct from old.branch_id))
  then raise exception 'PORTION_SNAPSHOT_IMMUTABLE'; end if;
  return new;
end;
$$;
create trigger trg_pos118_guard_portion_line_identity_v1
before insert or delete or update of metadata,notes,product_id,order_id,tenant_id,branch_id
on public.order_items for each row execute function app.pos118_guard_portion_line_identity_v1();

-- Scope validation happens before replay or any mutation, at the database
-- boundary as well as in the future authenticated HTTP integration.
create function app.pos118_require_portion_session_v1(
  p_tenant_id uuid,p_branch_id uuid,p_session_id uuid,p_actor uuid,p_shift_id uuid
) returns void language plpgsql security invoker set search_path='' as $$
begin
  if p_tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    or p_branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid
  then raise exception 'PORTION_SCOPE_FORBIDDEN'; end if;
  perform 1 from public.pos_sessions s
    join public.branch_devices d on d.id=s.device_id and d.tenant_id=s.tenant_id and d.branch_id=s.branch_id
    join public.shifts sh on sh.id=s.shift_id and sh.tenant_id=s.tenant_id and sh.branch_id=s.branch_id
    join public.user_branch_roles r on r.user_id=s.user_id and r.tenant_id=s.tenant_id and r.branch_id=s.branch_id
      and r.role::text=s.role
    where s.id=p_session_id and s.user_id=p_actor and s.tenant_id=p_tenant_id and s.branch_id=p_branch_id
      and s.status='active' and s.expires_at>now() and s.role in ('owner','manager','staff')
      and s.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and s.device_code='POS-118'
      and d.device_code='POS-118' and d.status='active' and d.is_active=true
      and s.shift_id=p_shift_id and sh.status='open'
    for share of s,d,sh,r;
  if not found then raise exception 'PORTION_SCOPE_FORBIDDEN'; end if;
end;
$$;

-- Reuse the verified live rate quote for eligible noodle dishes. Non-noodle
-- products on the same NEW pilot bill retain authoritative regular/special
-- price and base-recipe behavior. Snapshot per-item requirements for both.
create function app.pos118_build_portion_line_v1(
  p_tenant_id uuid,p_branch_id uuid,p_session_id uuid,p_actor uuid,p_shift_id uuid,p_line jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_choices constant uuid[] := array[
    'e14a2fee-37ca-465f-82c7-686ec7b362c6','f17d5446-abdf-4ad2-a64e-c02c4df7acc2',
    '59072ed3-c403-4dc2-918c-c9731633945e','350d37d3-f17b-452d-965a-d6503901bcec',
    '544ada52-15fb-492d-8ff2-2bd74fda6443','a9611df7-dd38-45e0-a763-9ee9d1ab328b',
    '2bb05d57-628a-4bb7-9e9e-69872dcef69a']::uuid[];
  v_products constant uuid[] := array[
    '3e1cb8af-4106-4922-8566-0f2f7637a35e','137ea7f3-88e6-48a2-a327-4e9187db3ac8',
    'f5635f3d-4a64-41c8-9f9b-b7198eaa6976','44932e7d-5c5e-44d2-a8d2-c610539b042f',
    '4a0df799-ce20-4b6d-87d2-733545b574c2','8ec4db72-dbd8-4546-bcc4-0bd03ed2dc84',
    'dc9da1b2-f2f3-43a1-b210-579cd5d8862f','4a938dae-8866-44ae-8fcb-e58a41ee353e']::uuid[];
  v_product public.products%rowtype;
  v_product_id uuid := (p_line->>'productId')::uuid;
  v_line_id uuid := (p_line->>'lineId')::uuid;
  v_qty integer := (p_line->>'quantity')::integer;
  v_claim bigint := (p_line->>'claimedUnitPriceSatang')::bigint;
  v_kind text := p_line->>'priceKind';
  v_note text := nullif(trim(coalesce(p_line->>'note','')),'');
  v_quote jsonb;
  v_portions jsonb := '[]'::jsonb;
  v_requirements jsonb;
  v_unit numeric;
  v_base numeric;
  v_choice_note text;
  v_snapshot jsonb;
begin
  if jsonb_typeof(p_line) is distinct from 'object' or
    (select count(*) from jsonb_object_keys(p_line))<>8 or
    not (p_line ?& array['lineId','productId','quantity','claimedUnitPriceSatang','priceKind','primaryIngredientId','selections','note'])
    or v_kind not in ('regular','special') or v_kind is null
    or v_qty not between 1 and 999 or v_claim not between 0 and 999999999999
    or (p_line->'note' <> 'null'::jsonb and jsonb_typeof(p_line->'note') <> 'string')
    or length(coalesce(v_note,''))>140
  then raise exception 'PORTION_INVALID_LINE'; end if;
  select * into v_product from public.products p where p.id=v_product_id and p.tenant_id=p_tenant_id
    and p.branch_id=p_branch_id and p.is_active and p.deleted_at is null for share;
  if not found then raise exception 'PORTION_PRODUCT_UNAVAILABLE'; end if;
  if v_product_id=any(v_products) then
    v_quote := public.pos118_quote_ingredient_portions_v1(p_tenant_id,p_branch_id,p_session_id,p_actor,p_shift_id,
      v_product_id,v_kind,(p_line->>'primaryIngredientId')::uuid,p_line->'selections',v_qty,v_claim);
    v_portions := v_quote->'portions';
    v_unit := (v_quote->>'unitPriceSatang')::numeric;
    v_base := (v_quote->>'basePriceSatang')::numeric;
    select string_agg(i.name||' x'||(v.value->>'portions'),', ' order by (v.value->>'ingredientId'))
      into v_choice_note from jsonb_array_elements(v_portions) v
      join public.ingredients i on i.id=(v.value->>'ingredientId')::uuid and i.tenant_id=p_tenant_id and i.branch_id=p_branch_id;
    -- Never trust the cashier's choice display notes. Keep selected names/counts
    -- and an optional free-form note, bounded by the existing edit contract.
    v_note := concat_ws(' | ',v_choice_note,v_note);
    if length(v_note)>240 then raise exception 'PORTION_NOTES_TOO_LONG'; end if;
    select coalesce(jsonb_agg(value-'stockQuantityGrams' order by value->>'ingredientId'),'[]'::jsonb)
      into v_portions from jsonb_array_elements(v_portions) value;
  else
    if p_line->'primaryIngredientId' is distinct from 'null'::jsonb
      or p_line->'selections' is distinct from '[]'::jsonb then raise exception 'PORTION_PRODUCT_NOT_ALLOWED'; end if;
    if v_kind='special' then
      if jsonb_typeof(v_product.metadata->'special_price') is distinct from 'number'
      then raise exception 'PORTION_BASE_PRICE_UNAVAILABLE'; end if;
      v_base := round((v_product.metadata->>'special_price')::numeric,2)*100;
    else v_base := round(v_product.price,2)*100;
    end if;
    v_unit := v_base;
    if v_unit is null or v_unit<>v_claim or v_unit<0 then raise exception 'PORTION_PRICE_MISMATCH'; end if;
  end if;
  -- Fixed non-choice recipe rows are retained exactly; eligible noodle-choice
  -- rows are removed from the base and replaced by the selected portions.
  if exists(select 1 from public.recipes r left join public.ingredients i
      on i.id=r.ingredient_id and i.tenant_id=r.tenant_id and i.branch_id=r.branch_id
    where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.product_id=v_product_id
      and not r.applies_when_takeaway_only and (i.id is null or r.quantity_per_item<=0))
  then raise exception 'PORTION_RECIPE_CHANGED'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('ingredientId',x.ingredient_id,'quantityPerItem',x.qty)
    order by x.ingredient_id),'[]'::jsonb) into v_requirements
  from (
    select r.ingredient_id,sum(r.quantity_per_item)::numeric qty from public.recipes r
      where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.product_id=v_product_id
        and not r.applies_when_takeaway_only
        and not (v_product_id=any(v_products) and r.ingredient_id=any(v_choices))
      group by r.ingredient_id
    union all
    select (value->>'ingredientId')::uuid,(value->>'selectedQuantityPerItemGrams')::numeric
      from jsonb_array_elements(v_portions) value
  ) x;
  v_snapshot := jsonb_build_object('version',1,'lineId',v_line_id,'productId',v_product_id,
    'priceKind',v_kind,'basePriceSatang',v_base,'unitPriceSatang',v_unit,
    'primaryIngredientId',p_line->'primaryIngredientId','portions',v_portions,'requirements',v_requirements);
  return jsonb_build_object('product_id',v_product_id,'quantity',v_qty,'unit_price',v_unit/100,
    'notes',v_note,'pos118_portion_snapshot',v_snapshot);
end;
$$;

revoke all on function app.pos118_consume_portion_line_permit_v1(public.order_items),
  app.pos118_guard_portion_line_identity_v1(),
  app.pos118_require_portion_session_v1(uuid,uuid,uuid,uuid,uuid),
  app.pos118_build_portion_line_v1(uuid,uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function app.pos118_consume_portion_line_permit_v1(public.order_items),
  app.pos118_guard_portion_line_identity_v1(),
  app.pos118_require_portion_session_v1(uuid,uuid,uuid,uuid,uuid),
  app.pos118_build_portion_line_v1(uuid,uuid,uuid,uuid,uuid,jsonb) to service_role;
-- Canonical production function definitions captured read-only on 2026-12-24.
-- Only new explicit snapshot/transaction branches alter behavior.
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
begin
  -- POS-118 snapshot path: consume a server-created transaction-bound permit.
  -- Never bypass the existing validation for any other metadata or scope.
  if coalesce(new.metadata,'{}'::jsonb) ? 'pos118_portion_snapshot' then
    if new.quantity=0 and (tg_op<>'UPDATE' or old.quantity<=0
      or coalesce(new.metadata->>'bill_line_state','')<>'cancelled') then
      raise exception 'INVALID_ITEM_QTY';
    end if;
    perform app.pos118_consume_portion_line_permit_v1(new);
    new.line_total := round(new.unit_price * new.quantity,2);
    return new;
  end if;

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
$function$;


CREATE OR REPLACE FUNCTION app.create_pos_order_tx(p_tenant_id uuid, p_branch_id uuid, p_shift_id uuid, p_created_by uuid, p_order_type order_type, p_channel text, p_table_id uuid, p_external_order_code text, p_customer_name text, p_notes text, p_app_total_amount numeric, p_discount_amount numeric, p_gp_amount numeric, p_delivery_pricing_channel text DEFAULT NULL::text, p_delivery_app_subtotal numeric DEFAULT NULL::numeric, p_delivery_commission_rate_pct numeric DEFAULT NULL::numeric, p_delivery_commission_amount numeric DEFAULT NULL::numeric, p_delivery_commission_vat_rate_pct numeric DEFAULT NULL::numeric, p_delivery_commission_vat_amount numeric DEFAULT NULL::numeric, p_delivery_platform_fee_amount numeric DEFAULT NULL::numeric, p_delivery_net_payout_amount numeric DEFAULT NULL::numeric, p_delivery_pricing_source_url text DEFAULT NULL::text, p_delivery_pricing_note text DEFAULT NULL::text, p_items jsonb DEFAULT '[]'::jsonb, p_request_id text DEFAULT NULL::text, p_order_no text DEFAULT NULL::text)
 RETURNS TABLE(order_id uuid, order_no text, order_status text, created_at timestamp with time zone, duplicate_request boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_existing_order record;
  v_order_id uuid;
  v_order_no text;
  v_subtotal numeric(12,2);
  v_discount numeric(12,2);
  v_gp numeric(12,2);
  v_total numeric(12,2);
  v_item jsonb;
  v_product_id uuid;
  v_qty numeric(12,3);
  v_unit_price numeric(12,2);
  v_line_total numeric(12,2);
  v_input_unit_price numeric(12,2);
  v_prefix text;
  v_allow_negative_stock boolean := false;
  rec record;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ORDER_ITEMS_REQUIRED';
  end if;

  if p_request_id is not null then
    select o.id, o.order_no, o.status, o.created_at
    into v_existing_order
    from public.orders o
    where o.tenant_id = p_tenant_id
      and o.branch_id = p_branch_id
      and o.request_id = p_request_id
    limit 1;

    if found then
      return query
      select v_existing_order.id, v_existing_order.order_no, v_existing_order.status::text, v_existing_order.created_at, true;
      return;
    end if;
  end if;

  if p_order_type not in ('dine_in', 'takeaway', 'delivery_manual') then
    raise exception 'INVALID_ORDER_TYPE';
  end if;

  if not exists (
    select 1
    from shifts s
    where s.id = p_shift_id
      and s.tenant_id = p_tenant_id
      and s.branch_id = p_branch_id
      and s.status = 'open'
  ) then
    raise exception 'SHIFT_NOT_OPEN';
  end if;

  select coalesce(s.allow_negative_stock, false)
  into v_allow_negative_stock
  from branch_inventory_settings s
  where s.tenant_id = p_tenant_id
    and s.branch_id = p_branch_id
  limit 1;

  v_subtotal := round(coalesce(p_app_total_amount, 0)::numeric, 2);
  v_discount := round(greatest(coalesce(p_discount_amount, 0), 0)::numeric, 2);
  v_gp := round(greatest(coalesce(p_gp_amount, 0), 0)::numeric, 2);
  v_total := round(v_subtotal - v_discount - v_gp, 2);

  if v_total < 0 then
    raise exception 'NEGATIVE_ORDER_TOTAL';
  end if;

  v_prefix := case p_order_type
    when 'dine_in' then 'DIN'
    when 'takeaway' then 'TKO'
    else 'DLV'
  end;

  v_order_id := gen_random_uuid();
  v_order_no := coalesce(
    p_order_no,
    format('%s-%s-%s', v_prefix, to_char(now(), 'YYYYMMDDHH24MISSMS'), substr(replace(v_order_id::text, '-', ''), 1, 6))
  );

  insert into orders (
    id, tenant_id, branch_id, shift_id, order_no, order_type, channel,
    delivery_status, table_id, external_order_code, customer_name, notes,
    subtotal, discount_amount, gp_amount, delivery_pricing_channel,
    delivery_app_subtotal, delivery_commission_rate_pct, delivery_commission_amount,
    delivery_commission_vat_rate_pct, delivery_commission_vat_amount,
    delivery_platform_fee_amount, delivery_net_payout_amount,
    delivery_pricing_source_url, delivery_pricing_note, total_amount,
    status, created_by, request_id
  )
  values (
    v_order_id, p_tenant_id, p_branch_id, p_shift_id, v_order_no, p_order_type, p_channel,
    case when p_order_type = 'delivery_manual' then 'pending'::delivery_status else null end,
    p_table_id, p_external_order_code, p_customer_name, p_notes,
    v_subtotal, v_discount, v_gp, p_delivery_pricing_channel,
    p_delivery_app_subtotal, p_delivery_commission_rate_pct, p_delivery_commission_amount,
    p_delivery_commission_vat_rate_pct, p_delivery_commission_vat_amount,
    p_delivery_platform_fee_amount, p_delivery_net_payout_amount,
    p_delivery_pricing_source_url, p_delivery_pricing_note, v_total,
    'queued', p_created_by, p_request_id
  );

  create temporary table if not exists pg_temp.pos_order_lines (
    product_id uuid not null,
    quantity numeric(12,3) not null,
    unit_price numeric(12,2) not null,
    line_total numeric(12,2) not null,
    notes text,
    metadata jsonb not null default '{}'::jsonb
  ) on commit drop;
  -- Pooled Postgres sessions may have created this temp table with the old shape.
  alter table pg_temp.pos_order_lines add column if not exists metadata jsonb not null default '{}'::jsonb;
  truncate table pg_temp.pos_order_lines;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_product_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'quantity')::numeric;
    v_input_unit_price := nullif(v_item->>'unit_price', '')::numeric;

    if v_product_id is null then
      raise exception 'INVALID_PRODUCT_ID';
    end if;
    if v_qty is null or v_qty <= 0 then
      raise exception 'INVALID_ITEM_QTY';
    end if;
    if v_input_unit_price is not null and v_input_unit_price < 0 then
      raise exception 'INVALID_ITEM_UNIT_PRICE';
    end if;

    select p.price
    into v_unit_price
    from products p
    where p.id = v_product_id
      and p.tenant_id = p_tenant_id
      and p.branch_id = p_branch_id
      and p.is_active = true;

    if not found then
      raise exception 'PRODUCT_NOT_FOUND:%', v_product_id;
    end if;

    v_unit_price := round(coalesce(v_input_unit_price, v_unit_price), 2);
    v_line_total := round(v_unit_price * v_qty, 2);

    insert into pg_temp.pos_order_lines(product_id, quantity, unit_price, line_total, notes, metadata)
    values (v_product_id, v_qty, v_unit_price, v_line_total,
      nullif(v_item->>'notes', ''),
      case when v_item ? 'pos118_portion_snapshot'
           then jsonb_build_object('pos118_portion_snapshot',v_item->'pos118_portion_snapshot')
           when v_item ? 'native_selection'
           then jsonb_build_object('native_selection', v_item->'native_selection')
           else '{}'::jsonb end);
  end loop;

  insert into order_items (
    tenant_id, branch_id, order_id, product_id, quantity, unit_price, line_total, notes, metadata
  )
  select p_tenant_id, p_branch_id, v_order_id, l.product_id, l.quantity, l.unit_price, l.line_total, l.notes,
    l.metadata
  from pg_temp.pos_order_lines l;

  for rec in
    -- Stock movement remains inside the SAME create_pos_order_tx transaction
    -- as order_items insert. Summing first allows ingredient removal (-delta)
    -- to reduce the base recipe deduction without crediting unsold inventory.
    with recipe_requirements as (
      select r.ingredient_id,
             sum(round((oi.quantity * r.quantity_per_item)::numeric, 0))::bigint as grams
      from order_items oi
      join recipes r on r.product_id = oi.product_id
        and r.tenant_id = p_tenant_id and r.branch_id = p_branch_id
      where oi.order_id = v_order_id and oi.tenant_id = p_tenant_id
        and oi.branch_id = p_branch_id
        and not (oi.metadata ? 'pos118_portion_snapshot')
        and (r.applies_when_takeaway_only = false
          or (r.applies_when_takeaway_only = true and p_order_type in ('takeaway','delivery_manual')))
      group by r.ingredient_id
    ),
    modifier_requirements as (
      select moi.ingredient_id,
        sum(round((oi.quantity * moi.quantity_delta_per_item)::numeric, 0))::bigint as grams
      from order_items oi
      cross join lateral jsonb_array_elements_text(
        case when jsonb_typeof(oi.metadata->'native_selection'->'modifier_option_ids')='array'
          then oi.metadata->'native_selection'->'modifier_option_ids'
          else '[]'::jsonb end
      ) picked(option_id)
      join product_modifier_options mo on mo.id = picked.option_id::uuid
        and mo.tenant_id = p_tenant_id and mo.branch_id = p_branch_id and mo.is_active
      join product_modifier_groups mg on mg.id = mo.group_id
        and mg.product_id = oi.product_id and mg.tenant_id = p_tenant_id
        and mg.branch_id = p_branch_id and mg.is_active
      join product_modifier_option_ingredients moi on moi.option_id = mo.id
        and moi.tenant_id = p_tenant_id and moi.branch_id = p_branch_id
      where oi.order_id = v_order_id and oi.tenant_id = p_tenant_id
        and oi.branch_id = p_branch_id
      group by moi.ingredient_id
    ),
    portion_requirements as (
      select (picked.value->>'ingredientId')::uuid ingredient_id,
        sum(round(oi.quantity*(picked.value->>'quantityPerItem')::numeric,0))::bigint grams
      from order_items oi
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(oi.metadata->'pos118_portion_snapshot'->'requirements')='array'
          then oi.metadata->'pos118_portion_snapshot'->'requirements' else '[]'::jsonb end
      ) picked(value)
      where oi.order_id=v_order_id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id
        and p_tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
        and p_branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
      group by 1
    ),
    effective_requirements as (
      select ingredient_id, sum(grams)::bigint as required_qty_grams
      from (
        select ingredient_id, grams from recipe_requirements
        union all
        select ingredient_id, grams from modifier_requirements
        union all
        select ingredient_id, grams from portion_requirements
      ) requirements
      group by ingredient_id
    )
    select ingredient_id, required_qty_grams
    from effective_requirements
    where required_qty_grams > 0
  loop
    update ingredients i
    set quantity_on_hand = round(i.quantity_on_hand - rec.required_qty_grams, 0)
    where i.id = rec.ingredient_id
      and i.tenant_id = p_tenant_id
      and i.branch_id = p_branch_id
      and (v_allow_negative_stock or i.quantity_on_hand >= rec.required_qty_grams);

    if not found then
      if exists (
        select 1 from ingredients i
        where i.id = rec.ingredient_id
          and i.tenant_id = p_tenant_id
          and i.branch_id = p_branch_id
      ) then
        raise exception 'INSUFFICIENT_STOCK:%', rec.ingredient_id;
      end if;
      raise exception 'INGREDIENT_NOT_FOUND:%', rec.ingredient_id;
    end if;

    insert into stock_movements (
      tenant_id, branch_id, ingredient_id, movement_type, quantity_delta,
      reason, ref_table, ref_id, created_by, request_id
    ) values (
      p_tenant_id, p_branch_id, rec.ingredient_id, 'sale_deduction',
      -rec.required_qty_grams, 'Auto deduction from POS sale', 'orders',
      v_order_id, p_created_by, null
    );
  end loop;

  return query
  select v_order_id, v_order_no, 'queued'::text, now(), false;
exception
  when unique_violation then
    if p_request_id is not null then
      select o.id, o.order_no, o.status, o.created_at
      into v_existing_order
      from public.orders o
      where o.tenant_id = p_tenant_id
        and o.branch_id = p_branch_id
        and o.request_id = p_request_id
      limit 1;
      if found then
        return query
        select v_existing_order.id, v_existing_order.order_no, v_existing_order.status::text, v_existing_order.created_at, true;
        return;
      end if;
    end if;
    raise;
end;
$function$;


CREATE OR REPLACE FUNCTION app.current_order_ingredient_requirements(p_tenant_id uuid, p_branch_id uuid, p_order_id uuid, p_order_type order_type)
 RETURNS TABLE(ingredient_id uuid, required_qty_grams bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
with base as (
  select r.ingredient_id, sum(round((oi.quantity*r.quantity_per_item)::numeric,0))::bigint grams
  from public.order_items oi
  join public.recipes r on r.product_id=oi.product_id
    and r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
  where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id
    and oi.quantity>0 and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
    and not (oi.metadata ? 'pos118_portion_snapshot')
    and (not r.applies_when_takeaway_only or p_order_type in ('takeaway','delivery_manual'))
  group by r.ingredient_id
),
selected as (
  select oi.quantity,oi.product_id,picked.id as option_id
  from public.order_items oi
  cross join lateral jsonb_array_elements_text(
    case when jsonb_typeof(oi.metadata->'native_selection'->'modifier_option_ids')='array'
      then oi.metadata->'native_selection'->'modifier_option_ids' else '[]'::jsonb end
  ) picked(id)
  where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id
    and oi.quantity>0 and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
),
modifier as (
  select moi.ingredient_id,
    sum(round((sel.quantity*moi.quantity_delta_per_item)::numeric,0))::bigint grams
  from selected sel
  join public.product_modifier_options o
    on o.id=case when sel.option_id ~* '^[a-f0-9-]{36}$'
      then sel.option_id::uuid else null::uuid end
    and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id
  join public.product_modifier_groups g on g.id=o.group_id
    and g.product_id=sel.product_id and g.tenant_id=p_tenant_id and g.branch_id=p_branch_id
  join public.product_modifier_option_ingredients moi on moi.option_id=o.id
    and moi.tenant_id=p_tenant_id and moi.branch_id=p_branch_id
  group by moi.ingredient_id
), portion as (
  select (picked.value->>'ingredientId')::uuid ingredient_id,
    sum(round(oi.quantity*(picked.value->>'quantityPerItem')::numeric,0))::bigint grams
  from public.order_items oi
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(oi.metadata->'pos118_portion_snapshot'->'requirements')='array'
      then oi.metadata->'pos118_portion_snapshot'->'requirements' else '[]'::jsonb end
  ) picked(value)
  where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id
    and oi.quantity>0 and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled'
    and p_tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    and p_branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
  group by 1
)
select ingredient_id, greatest(sum(grams),0)::bigint as required_qty_grams
from (
  select ingredient_id,grams from base
  union all
  select ingredient_id,grams from modifier
  union all
  select ingredient_id,grams from portion
) components
group by ingredient_id
$function$;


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
  if p_tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    and p_branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid then
    if exists(select 1 from app.pos118_portion_order_v1 x where x.order_id=p_order_id
        and x.tenant_id=p_tenant_id and x.branch_id=p_branch_id)
      and not exists(select 1 from app.pos118_portion_order_context_v1 c where c.tx_id=txid_current()
        and c.order_id=p_order_id and c.tenant_id=p_tenant_id and c.branch_id=p_branch_id)
    then raise exception 'PORTION_ORDER_REQUIRES_SCOPED_WRITE'; end if;
  end if;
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
      coalesce(nullif(value->'native_selection'->>'cart_line_id',''),
        nullif(value->'pos118_portion_snapshot'->>'lineId','')) native_line_id,
      sum(nullif(value->>'quantity','')::numeric) quantity,
      max(nullif(value->>'unit_price','')::numeric) unit_price,
      (jsonb_agg(value->'native_selection') filter(where value ? 'native_selection'))->0 native_selection,
      (jsonb_agg(value->'pos118_portion_snapshot') filter(where value ? 'pos118_portion_snapshot'))->0 portion_snapshot
    from jsonb_array_elements(p_items) value
    group by 1,2,3
  )
  select p.id,ni.notes,ni.quantity,coalesce(ni.unit_price,p.price),
    round(ni.quantity*coalesce(ni.unit_price,p.price),2),p.name,p.is_active,
    case when ni.portion_snapshot is not null then jsonb_build_object('pos118_portion_snapshot',ni.portion_snapshot)
      when ni.native_selection is not null then jsonb_build_object('native_selection',ni.native_selection) else '{}'::jsonb end,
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
    and ((ti.native_line_id is not null and coalesce(oi.metadata->'native_selection'->>'cart_line_id',oi.metadata->'pos118_portion_snapshot'->>'lineId')=ti.native_line_id)
      or (ti.native_line_id is null and not (coalesce(oi.metadata,'{}'::jsonb) ? 'native_selection')
        and not (coalesce(oi.metadata,'{}'::jsonb) ? 'pos118_portion_snapshot')
        and coalesce(oi.notes,'')=coalesce(ti.notes,'')));
  if exists(select 1 from pg_temp.dine_in_target_items ti where ti.product_active=false and ti.order_item_id is null) then raise exception 'PRODUCT_NOT_AVAILABLE'; end if;
  update public.order_items oi set quantity=ti.quantity,unit_price=ti.unit_price,line_total=ti.line_total,notes=ti.notes,name=coalesce(ti.product_name,oi.name),metadata=((coalesce(oi.metadata,'{}'::jsonb)-'bill_line_state'-'native_selection'-'kitchen_delta_quantity'-'kitchen_delta_kind')||ti.native_metadata)||jsonb_build_object('pos_edit_updated_at',now()) from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  with inserted as(insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,name,metadata) select p_tenant_id,p_branch_id,p_order_id,ti.product_id,ti.quantity,ti.unit_price,ti.line_total,ti.notes,ti.product_name,jsonb_build_object('source','pos_dine_in_edit')||ti.native_metadata from pg_temp.dine_in_target_items ti where ti.order_item_id is null returning id,product_id,notes,metadata)
  update pg_temp.dine_in_target_items ti set order_item_id=i.id,existing_quantity=0,delta=ti.quantity from inserted i where ti.order_item_id is null and ti.product_id=i.product_id and ((ti.native_line_id is not null and coalesce(i.metadata->'native_selection'->>'cart_line_id',i.metadata->'pos118_portion_snapshot'->>'lineId')=ti.native_line_id) or (ti.native_line_id is null and not (coalesce(i.metadata,'{}'::jsonb) ? 'native_selection') and not (coalesce(i.metadata,'{}'::jsonb) ? 'pos118_portion_snapshot') and coalesce(ti.notes,'')=coalesce(i.notes,'')));
  if exists(select 1 from pg_temp.dine_in_target_items where order_item_id is null) then raise exception 'DINE_IN_TARGET_ITEM_BIND_FAILED'; end if;
  update public.order_items oi set metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('kitchen_delta_quantity',ti.delta,'kitchen_delta_kind','add') from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and ti.delta>0 and coalesce(ti.existing_quantity,0)>0 and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  select coalesce(array_agg(order_item_id order by order_item_id),array[]::uuid[]) into v_add_item_ids from pg_temp.dine_in_target_items where order_item_id is not null and delta>0 and coalesce(existing_quantity,0)>0;
  if coalesce(array_length(v_add_item_ids,1),0)>0 then select md5(string_agg(id::text||':'||(metadata->>'kitchen_delta_quantity'),',' order by id)) into v_event_hash from public.order_items where id=any(v_add_item_ids); perform * from app.enqueue_kitchen_order(p_tenant_id,p_branch_id,p_order_id,'order:'||p_order_id::text||':pos-edit:add:'||v_event_hash,'add',v_add_item_ids); update public.order_items set metadata=metadata-'kitchen_delta_quantity'-'kitchen_delta_kind' where id=any(v_add_item_ids); end if;
  update public.order_items oi set quantity=0,line_total=0,metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('bill_line_state','cancelled','cancelled_quantity',oi.quantity,'kitchen_delta_quantity',oi.quantity,'kitchen_delta_kind','cancel','pos_edit_cancelled_at',now()) where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.quantity>0 and coalesce(oi.metadata->>'bill_line_state','active')<>'cancelled' and not exists(select 1 from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id);
  update public.order_items oi set metadata=coalesce(oi.metadata,'{}'::jsonb)||jsonb_build_object('kitchen_delta_quantity',abs(ti.delta),'kitchen_delta_kind','cancel') from pg_temp.dine_in_target_items ti where ti.order_item_id=oi.id and ti.delta<0 and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id;
  select coalesce(array_agg(oi.id order by oi.id),array[]::uuid[]) into v_cancel_item_ids from public.order_items oi where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id and oi.metadata->>'kitchen_delta_kind'='cancel' and coalesce((oi.metadata->>'kitchen_delta_quantity')::numeric,0)>0;
  if coalesce(array_length(v_cancel_item_ids,1),0)>0 then select md5(string_agg(id::text||':'||(metadata->>'kitchen_delta_quantity'),',' order by id)) into v_event_hash from public.order_items where id=any(v_cancel_item_ids); perform * from app.enqueue_kitchen_order(p_tenant_id,p_branch_id,p_order_id,'order:'||p_order_id::text||':pos-edit:cancel:'||v_event_hash||coalesce((select ':'||md5(c.request_id) from app.pos118_portion_order_context_v1 c where c.tx_id=txid_current() and c.order_id=p_order_id),''),'cancel',v_cancel_item_ids); update public.order_items set metadata=metadata-'kitchen_delta_quantity'-'kitchen_delta_kind' where id=any(v_cancel_item_ids); end if;
  -- Legacy Web/Tablet table changes are not affected by the Native-only stock
  -- reconciliation. Canceled Native items retain their selection metadata.
  if exists (
    select 1 from public.order_items oi
    where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id
      and oi.branch_id=p_branch_id and (oi.metadata ? 'native_selection' or oi.metadata ? 'pos118_portion_snapshot')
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

-- Recover the exact recorded result before reloading tax settings or the
-- current table state. The caller must present the same authenticated actor,
-- shift, request key and original client-visible mutation identity. This is
-- not a second commit and never recalculates a historical quote or tax.
create function public.pos118_recover_portion_dine_in_v1(
  p_tenant_id uuid,p_branch_id uuid,p_session_id uuid,p_actor uuid,p_shift_id uuid,
  p_table_id uuid,p_order_id uuid,p_expected_revision integer,p_request_id text,
  p_items jsonb,p_subtotal numeric,p_discount numeric,p_grand_total numeric
) returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='5s' as $$
declare
  v_prior app.pos118_portion_request_v1%rowtype;
  v_identity jsonb;
begin
  perform app.pos118_require_portion_session_v1(p_tenant_id,p_branch_id,p_session_id,p_actor,p_shift_id);
  if p_table_id is null or p_request_id is null
    or p_request_id !~ '^pos118-portions-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or p_expected_revision is null or p_expected_revision<0 or p_expected_revision>=2147483647
    or (p_order_id is null and p_expected_revision<>0) or (p_order_id is not null and p_expected_revision=0)
    or jsonb_typeof(p_items) is distinct from 'array'
    or p_subtotal is null or p_discount is null or p_grand_total is null
    or p_subtotal<>round(p_subtotal,2) or p_discount<>round(p_discount,2) or p_grand_total<>round(p_grand_total,2)
    or p_subtotal<0 or p_subtotal>9999999999.99 or p_discount<0 or p_discount>p_subtotal
    or p_grand_total<0 or p_grand_total>9999999999.99
  then raise exception 'PORTION_INVALID_REQUEST'; end if;
  if jsonb_array_length(p_items)>100 or (p_order_id is null and jsonb_array_length(p_items)=0)
    then raise exception 'PORTION_INVALID_REQUEST'; end if;
  select * into v_prior from app.pos118_portion_request_v1 x where x.tenant_id=p_tenant_id
    and x.branch_id=p_branch_id and x.request_id=p_request_id;
  if not found then return null; end if;
  v_identity:=jsonb_build_object('tableId',p_table_id,'orderId',p_order_id,'shiftId',p_shift_id,
    'revision',p_expected_revision,'items',p_items,'subtotal',p_subtotal,'discount',p_discount,'grandTotal',p_grand_total);
  if v_prior.actor_id<>p_actor or (v_prior.payload-'taxLines'-'taxTotal') is distinct from v_identity
    then raise exception 'PORTION_REQUEST_CONFLICT'; end if;
  return v_prior.result||jsonb_build_object('duplicateRequest',true);
end;
$$;
revoke all on function public.pos118_recover_portion_dine_in_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,numeric,numeric,numeric)
  from public,anon,authenticated,service_role;
grant execute on function public.pos118_recover_portion_dine_in_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,numeric,numeric,numeric)
  to service_role;

-- Service-only atomic entry point. Create or edit ONE new pilot dine-in bill.
-- Server supplies actor/session/shift and tax data; no caller-supplied snapshot.
create function public.pos118_commit_portion_dine_in_v1(
  p_tenant_id uuid,p_branch_id uuid,p_session_id uuid,p_actor uuid,p_shift_id uuid,
  p_table_id uuid,p_order_id uuid,p_expected_revision integer,p_request_id text,
  p_items jsonb,p_subtotal numeric,p_discount numeric,p_tax_total numeric,p_grand_total numeric,
  p_tax_lines jsonb default '[]'::jsonb,p_order_no text default null
) returns jsonb language plpgsql security invoker set search_path='' set lock_timeout='5s' as $$
declare
  v_session public.table_bill_sessions%rowtype;
  v_order public.orders%rowtype;
  v_registry app.pos118_portion_order_v1%rowtype;
  v_prior app.pos118_portion_request_v1%rowtype;
  v_old_line public.order_items%rowtype;
  v_line jsonb;
  v_canonical jsonb;
  v_items jsonb := '[]'::jsonb;
  v_snapshot jsonb;
  v_seen uuid[] := array[]::uuid[];
  v_line_id uuid;
  v_product_id uuid;
  v_qty integer;
  v_price bigint;
  v_order_id uuid := p_order_id;
  v_revision integer;
  v_request_payload jsonb;
  v_result jsonb;
  v_rpc_result record;
  v_expected_subtotal numeric := 0;
  v_tax_sum numeric;
begin
  perform app.pos118_require_portion_session_v1(p_tenant_id,p_branch_id,p_session_id,p_actor,p_shift_id);
  if p_table_id is null or p_expected_revision is null or p_expected_revision<0 or p_expected_revision>=2147483647
    or p_request_id is null or p_request_id !~ '^pos118-portions-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or jsonb_typeof(p_items) is distinct from 'array' or jsonb_typeof(p_tax_lines) is distinct from 'array'
    or p_subtotal is null or p_discount is null or p_tax_total is null or p_grand_total is null
    or p_subtotal<>round(p_subtotal,2) or p_discount<>round(p_discount,2)
    or p_tax_total<>round(p_tax_total,2) or p_grand_total<>round(p_grand_total,2)
    or p_subtotal<0 or p_subtotal>9999999999.99 or p_discount<0 or p_discount>p_subtotal
    or p_grand_total<0 or p_grand_total>9999999999.99
    or p_grand_total<>greatest(p_subtotal-p_discount+p_tax_total,0)
    or (p_order_id is null and p_expected_revision<>0) or (p_order_id is not null and p_expected_revision=0)
  then raise exception 'PORTION_INVALID_REQUEST'; end if;
  if jsonb_array_length(p_items)>100 or (p_order_id is null and jsonb_array_length(p_items)=0)
    or jsonb_array_length(p_tax_lines)>24 then raise exception 'PORTION_INVALID_REQUEST'; end if;
  if exists(select 1 from jsonb_array_elements(p_tax_lines) x where jsonb_typeof(x->'amount') is distinct from 'number')
    then raise exception 'PORTION_INVALID_TAX'; end if;
  select coalesce(sum((x->>'amount')::numeric),0) into v_tax_sum from jsonb_array_elements(p_tax_lines) x;
  if v_tax_sum<>p_tax_total then raise exception 'PORTION_INVALID_TAX'; end if;

  -- Replay exact original input, not a second sale or a fresh quote. The order
  -- number is generated by the server and not part of client mutation identity.
  v_request_payload := jsonb_build_object('tableId',p_table_id,'orderId',p_order_id,'shiftId',p_shift_id,
    'revision',p_expected_revision,'items',p_items,'subtotal',p_subtotal,'discount',p_discount,
    'taxTotal',p_tax_total,'grandTotal',p_grand_total,'taxLines',p_tax_lines);
  select * into v_prior from app.pos118_portion_request_v1 x where x.tenant_id=p_tenant_id
    and x.branch_id=p_branch_id and x.request_id=p_request_id;
  if found then
    if v_prior.actor_id<>p_actor or v_prior.payload is distinct from v_request_payload
    then raise exception 'PORTION_REQUEST_CONFLICT'; end if;
    return v_prior.result||jsonb_build_object('duplicateRequest',true);
  end if;

  -- Match canonical table-lock ordering. Prevent two first creates for one table.
  select * into v_session from public.table_bill_sessions s where s.tenant_id=p_tenant_id
    and s.branch_id=p_branch_id and s.table_id=p_table_id
    and s.status in ('open','ordering') and s.closed_at is null
    order by s.opened_at desc limit 1 for update;
  if not found then raise exception 'TABLE_BILL_NOT_OPEN'; end if;
  select * into v_prior from app.pos118_portion_request_v1 x where x.tenant_id=p_tenant_id
    and x.branch_id=p_branch_id and x.request_id=p_request_id;
  if found then
    if v_prior.actor_id<>p_actor or v_prior.payload is distinct from v_request_payload
    then raise exception 'PORTION_REQUEST_CONFLICT'; end if;
    return v_prior.result||jsonb_build_object('duplicateRequest',true);
  end if;

  -- The session lock above serializes table writes; this table row check is
  -- AFTER exact replay so an already committed receipt is still recoverable.
  perform 1 from public.dining_tables dt where dt.id=p_table_id and dt.tenant_id=p_tenant_id
    and dt.branch_id=p_branch_id and dt.is_active and dt.status not in ('disabled','reserved') for share;
  if not found then raise exception 'PORTION_TABLE_UNAVAILABLE'; end if;

  if p_order_id is null then
    if v_session.order_id is not null then raise exception 'PORTION_EXISTING_BILL_RELOAD'; end if;
    if exists(select 1 from public.orders o where o.tenant_id=p_tenant_id and o.branch_id=p_branch_id
      and o.request_id=p_request_id) then raise exception 'PORTION_REQUEST_CONFLICT'; end if;
    v_revision:=1;
  else
    if v_session.order_id is distinct from p_order_id then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
    select * into v_order from public.orders o where o.id=p_order_id and o.tenant_id=p_tenant_id
      and o.branch_id=p_branch_id and o.table_id=p_table_id and o.order_type='dine_in' and o.channel='storefront'
      and o.status='queued' for update;
    if not found then raise exception 'PORTION_ORDER_NOT_QUEUED'; end if;
    select * into v_registry from app.pos118_portion_order_v1 x where x.order_id=p_order_id
      and x.tenant_id=p_tenant_id and x.branch_id=p_branch_id and x.table_id=p_table_id for update;
    if not found then raise exception 'PORTION_LEGACY_BILL_NOT_ENROLLED'; end if;
    if v_registry.revision<>p_expected_revision then raise exception 'PORTION_ORDER_REVISION_CONFLICT'; end if;
    -- Never "repair" older or unexpected ledger differences during an edit.
    if exists(select 1 from public.order_items oi where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id
        and oi.branch_id=p_branch_id and not (oi.metadata ? 'pos118_portion_snapshot'))
      or exists(
        select 1 from app.current_order_ingredient_requirements(p_tenant_id,p_branch_id,p_order_id,'dine_in') d
        full join (select sm.ingredient_id,(-sum(sm.quantity_delta))::bigint qty
          from public.stock_movements sm where sm.tenant_id=p_tenant_id and sm.branch_id=p_branch_id
            and sm.ref_table='orders' and sm.ref_id=p_order_id and sm.movement_type in ('sale_deduction','sale_void_restore')
          group by sm.ingredient_id) a using(ingredient_id)
        where coalesce(d.required_qty_grams,0)<>coalesce(a.qty,0)
      ) then raise exception 'PORTION_STOCK_LEDGER_CONFLICT'; end if;
    v_revision:=v_registry.revision+1;
  end if;

  -- Strictly bound input and validate all IDs/quantities before acquiring locks.
  for v_line in select value from jsonb_array_elements(p_items)
  loop
    if jsonb_typeof(v_line) is distinct from 'object'
      or jsonb_typeof(v_line->'lineId') is distinct from 'string'
      or jsonb_typeof(v_line->'productId') is distinct from 'string'
      or not coalesce((v_line->>'lineId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false)
      or not coalesce((v_line->>'productId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false)
      or jsonb_typeof(v_line->'quantity') is distinct from 'number'
      or not coalesce((v_line->>'quantity') ~ '^[1-9][0-9]{0,2}$',false)
      or jsonb_typeof(v_line->'claimedUnitPriceSatang') is distinct from 'number'
      or not coalesce((v_line->>'claimedUnitPriceSatang') ~ '^(0|[1-9][0-9]{0,11})$',false)
    then raise exception 'PORTION_INVALID_LINE'; end if;
    v_line_id:=(v_line->>'lineId')::uuid;
    if v_line_id=any(v_seen) then raise exception 'PORTION_DUPLICATE_LINE'; end if;
    v_seen:=array_append(v_seen,v_line_id);
  end loop;

  -- Lock stock rows in a deterministic order BEFORE calling quote functions
  -- (which take share locks), avoiding share-to-update lock upgrade deadlocks.
  perform 1 from public.ingredients i where i.tenant_id=p_tenant_id and i.branch_id=p_branch_id
    and i.id in (
      select r.ingredient_id from public.recipes r where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
        and r.product_id in(select (value->>'productId')::uuid from jsonb_array_elements(p_items))
      union
      select (picked.value->>'ingredientId')::uuid from public.order_items oi
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(oi.metadata->'pos118_portion_snapshot'->'requirements')='array'
          then oi.metadata->'pos118_portion_snapshot'->'requirements' else '[]'::jsonb end
      ) picked(value)
      where oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id and oi.order_id=p_order_id
    ) order by i.id for update;

  insert into app.pos118_portion_order_context_v1(tx_id,tenant_id,branch_id,table_id,order_id,request_id)
    values(txid_current(),p_tenant_id,p_branch_id,p_table_id,p_order_id,p_request_id);
  for v_line in select value from jsonb_array_elements(p_items)
  loop
    v_line_id:=(v_line->>'lineId')::uuid;
    v_product_id:=(v_line->>'productId')::uuid;
    v_qty:=(v_line->>'quantity')::integer;
    v_price:=(v_line->>'claimedUnitPriceSatang')::bigint;
    select * into v_old_line from public.order_items oi where oi.order_id=p_order_id
      and oi.tenant_id=p_tenant_id and oi.branch_id=p_branch_id
      and oi.metadata->'pos118_portion_snapshot'->>'lineId'=v_line_id::text;
    if found then
      if v_line->'retain' is distinct from 'true'::jsonb
        or (select count(*) from jsonb_object_keys(v_line))<>5
        or not (v_line ?& array['lineId','productId','quantity','claimedUnitPriceSatang','retain'])
        or v_old_line.quantity<=0 or v_qty>v_old_line.quantity
        or v_product_id<>v_old_line.product_id or v_price<>round(v_old_line.unit_price*100,0)
      then raise exception 'PORTION_RETAINED_LINE_CHANGED'; end if;
      -- Existing price/selection stays immutable even after a rate edit.
      -- Additional bowls must be new line IDs at current configured prices.
      v_snapshot:=v_old_line.metadata->'pos118_portion_snapshot';
      v_canonical:=jsonb_build_object('product_id',v_product_id,'quantity',v_qty,'unit_price',v_old_line.unit_price,
        'notes',v_old_line.notes,'pos118_portion_snapshot',v_snapshot);
      insert into app.pos118_portion_line_permit_v1 values(txid_current(),v_line_id,v_old_line.id,v_product_id,
        v_qty,v_old_line.unit_price,v_old_line.notes,v_snapshot);
    else
      if v_line ? 'retain' then raise exception 'PORTION_RETAINED_LINE_NOT_FOUND'; end if;
      v_canonical:=app.pos118_build_portion_line_v1(p_tenant_id,p_branch_id,p_session_id,p_actor,p_shift_id,v_line);
      v_snapshot:=v_canonical->'pos118_portion_snapshot';
      insert into app.pos118_portion_line_permit_v1 values(txid_current(),v_line_id,null,v_product_id,
        v_qty,(v_canonical->>'unit_price')::numeric,v_canonical->>'notes',v_snapshot);
    end if;
    v_expected_subtotal:=v_expected_subtotal+round(v_qty*(v_canonical->>'unit_price')::numeric,2);
    v_items:=v_items||jsonb_build_array(v_canonical);
  end loop;
  -- A cancellation is also a validated one-use capability for the original
  -- snapshot, not a reconstructed current ingredient rate or recipe.
  insert into app.pos118_portion_line_permit_v1
    select txid_current(),(oi.metadata->'pos118_portion_snapshot'->>'lineId')::uuid,oi.id,oi.product_id,
      0,oi.unit_price,oi.notes,oi.metadata->'pos118_portion_snapshot'
    from public.order_items oi where oi.order_id=p_order_id and oi.tenant_id=p_tenant_id
      and oi.branch_id=p_branch_id and oi.quantity>0
      and not((oi.metadata->'pos118_portion_snapshot'->>'lineId')::uuid=any(v_seen));
  if v_expected_subtotal<>p_subtotal then raise exception 'PORTION_SUBTOTAL_MISMATCH'; end if;

  if p_order_id is null then
    select * into v_rpc_result from app.create_pos_order_tx(
      p_tenant_id,p_branch_id,p_shift_id,p_actor,'dine_in','storefront',p_table_id,null,null,null,
      p_subtotal,p_discount,0,null,null,null,null,null,null,null,null,null,null,v_items,p_request_id,p_order_no);
    if not found or v_rpc_result.duplicate_request then raise exception 'PORTION_REQUEST_CONFLICT'; end if;
    v_order_id:=v_rpc_result.order_id;
    insert into app.pos118_portion_order_v1 values(v_order_id,p_tenant_id,p_branch_id,p_table_id,v_revision);
    update public.orders o set tax_total=p_tax_total,grand_total=p_grand_total,total_amount=p_grand_total,
      metadata=coalesce(o.metadata,'{}'::jsonb)||jsonb_build_object('tax_lines',p_tax_lines,'pos118_portion_revision',v_revision),
      updated_at=now() where o.id=v_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id returning * into v_order;
    if not found then raise exception 'PORTION_ORDER_NOT_FOUND'; end if;
    update public.table_bill_sessions s set order_id=v_order_id,status='ordering',
      metadata=coalesce(s.metadata,'{}'::jsonb)||jsonb_build_object('last_order_id',v_order_id,'last_order_no',v_order.order_no),
      updated_at=now() where s.id=v_session.id and s.order_id is null;
    if not found then raise exception 'TABLE_BILL_ORDER_CONFLICT'; end if;
  else
    select * into v_rpc_result from app.replace_queued_dine_in_order_tx(
      p_tenant_id,p_branch_id,p_shift_id,p_actor,p_order_id,p_table_id,v_items,p_subtotal,p_discount,0,
      p_tax_total,p_grand_total,p_tax_lines);
    if not found then raise exception 'PORTION_ORDER_NOT_FOUND'; end if;
    update app.pos118_portion_order_v1 set revision=v_revision where order_id=p_order_id
      and tenant_id=p_tenant_id and branch_id=p_branch_id and revision=p_expected_revision;
    if not found then raise exception 'PORTION_ORDER_REVISION_CONFLICT'; end if;
    update public.orders o set metadata=coalesce(o.metadata,'{}'::jsonb)||jsonb_build_object('pos118_portion_revision',v_revision)
      where o.id=p_order_id and o.tenant_id=p_tenant_id and o.branch_id=p_branch_id returning * into v_order;
  end if;
  if exists(select 1 from app.pos118_portion_line_permit_v1 p where p.tx_id=txid_current())
  then raise exception 'PORTION_UNUSED_LINE_PERMIT'; end if;
  delete from app.pos118_portion_order_context_v1 c where c.tx_id=txid_current();
  v_result:=jsonb_build_object('orderId',v_order_id,'orderNo',v_order.order_no,'status',v_order.status,
    'tableId',p_table_id,'revision',v_revision,'totalAmount',v_order.total_amount,
    'createdAt',v_order.created_at,'subtotal',v_order.subtotal,'discountAmount',v_order.discount_amount,
    'taxTotal',v_order.tax_total,'taxLines',p_tax_lines,'duplicateRequest',false);
  insert into app.pos118_portion_request_v1(tenant_id,branch_id,request_id,actor_id,payload,result)
    values(p_tenant_id,p_branch_id,p_request_id,p_actor,v_request_payload,v_result);
  return v_result;
end;
$$;
revoke all on function public.pos118_commit_portion_dine_in_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,numeric,numeric,numeric,numeric,jsonb,text)
  from public,anon,authenticated,service_role;
grant execute on function public.pos118_commit_portion_dine_in_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,numeric,numeric,numeric,numeric,jsonb,text)
  to service_role;
commit;
