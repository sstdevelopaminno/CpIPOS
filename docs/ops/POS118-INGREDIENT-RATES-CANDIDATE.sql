-- DRAFT candidate only. Not in supabase/migrations and not executed on production.
-- Run only in isolated PostgreSQL fixture. Generate an approved migration after
-- provenance review and complete transactional sales integration.
begin;

create table public.pos118_ingredient_portion_rates (
  tenant_id uuid not null check (tenant_id = '81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
  branch_id uuid not null check (branch_id = '98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
  ingredient_id uuid not null references public.ingredients(id) on delete restrict
    check (ingredient_id in (
      'e14a2fee-37ca-465f-82c7-686ec7b362c6','f17d5446-abdf-4ad2-a64e-c02c4df7acc2',
      '59072ed3-c403-4dc2-918c-c9731633945e','350d37d3-f17b-452d-965a-d6503901bcec',
      '544ada52-15fb-492d-8ff2-2bd74fda6443','a9611df7-dd38-45e0-a763-9ee9d1ab328b',
      '2bb05d57-628a-4bb7-9e9e-69872dcef69a'
    )),
  rate_satang bigint check (rate_satang between 0 and 999999999999),
  revision integer not null check (revision > 0),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, branch_id, ingredient_id)
);
alter table public.pos118_ingredient_portion_rates enable row level security;
revoke all on public.pos118_ingredient_portion_rates from public, anon, authenticated, service_role;
grant select, insert, update on public.pos118_ingredient_portion_rates to service_role;

create table public.pos118_ingredient_portion_rate_audit (
  tenant_id uuid not null,
  branch_id uuid not null,
  ingredient_id uuid not null,
  revision integer not null check (revision > 0),
  old_rate_satang bigint check (old_rate_satang between 0 and 999999999999),
  new_rate_satang bigint check (new_rate_satang between 0 and 999999999999),
  actor_id uuid not null,
  changed_at timestamptz not null default now(),
  primary key (tenant_id, branch_id, ingredient_id, revision),
  foreign key (tenant_id, branch_id, ingredient_id)
    references public.pos118_ingredient_portion_rates(tenant_id, branch_id, ingredient_id) on delete restrict
);
alter table public.pos118_ingredient_portion_rate_audit enable row level security;
revoke all on public.pos118_ingredient_portion_rate_audit from public, anon, authenticated, service_role;
grant select, insert on public.pos118_ingredient_portion_rate_audit to service_role;

create function public.pos118_set_ingredient_portion_rate_v1(
  p_tenant_id uuid, p_branch_id uuid, p_actor uuid,
  p_ingredient_id uuid, p_rate_satang bigint, p_expected_revision integer
) returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  v_old public.pos118_ingredient_portion_rates%rowtype;
  v_revision integer;
begin
  if p_tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    or p_branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    or p_actor is null or p_ingredient_id is null
    or p_ingredient_id not in (
      'e14a2fee-37ca-465f-82c7-686ec7b362c6','f17d5446-abdf-4ad2-a64e-c02c4df7acc2',
      '59072ed3-c403-4dc2-918c-c9731633945e','350d37d3-f17b-452d-965a-d6503901bcec',
      '544ada52-15fb-492d-8ff2-2bd74fda6443','a9611df7-dd38-45e0-a763-9ee9d1ab328b',
      '2bb05d57-628a-4bb7-9e9e-69872dcef69a'
    )
  then raise exception 'RATE_FORBIDDEN'; end if;
  -- Hold the matching membership for the rate-write transaction, so revocation
  -- or role change cannot race past a completed authorization check.
  perform 1 from public.user_branch_roles r where r.tenant_id=p_tenant_id
    and r.branch_id=p_branch_id and r.user_id=p_actor and r.role in ('owner','manager')
    for share;
  if not found then raise exception 'RATE_FORBIDDEN'; end if;
  perform 1 from public.ingredients i where i.id=p_ingredient_id
    and i.tenant_id=p_tenant_id and i.branch_id=p_branch_id and i.base_unit='gram'
    and left(i.name,13)<>'__archived__:' and left(i.name,6)<>'STOCK:'
    for share;
  if not found then raise exception 'RATE_FORBIDDEN'; end if;
  if p_expected_revision is null or p_expected_revision<0 or p_expected_revision>=2147483647
    or (p_rate_satang is not null and (p_rate_satang<0 or p_rate_satang>999999999999))
  then raise exception 'RATE_INVALID'; end if;

  select * into v_old from public.pos118_ingredient_portion_rates r
    where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.ingredient_id=p_ingredient_id for update;
  if not found then
    if p_expected_revision<>0 then raise exception 'RATE_REVISION_CONFLICT'; end if;
    insert into public.pos118_ingredient_portion_rates(tenant_id,branch_id,ingredient_id,rate_satang,revision,updated_by)
      values(p_tenant_id,p_branch_id,p_ingredient_id,p_rate_satang,1,p_actor)
      on conflict do nothing returning revision into v_revision;
    if not found then raise exception 'RATE_REVISION_CONFLICT'; end if;
  else
    if v_old.revision<>p_expected_revision then raise exception 'RATE_REVISION_CONFLICT'; end if;
    if v_old.rate_satang is not distinct from p_rate_satang then return v_old.revision; end if;
    update public.pos118_ingredient_portion_rates r set rate_satang=p_rate_satang,
      revision=r.revision+1,updated_by=p_actor,updated_at=now()
      where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.ingredient_id=p_ingredient_id
      returning revision into v_revision;
  end if;

  insert into public.pos118_ingredient_portion_rate_audit(tenant_id,branch_id,ingredient_id,revision,old_rate_satang,new_rate_satang,actor_id)
    values(p_tenant_id,p_branch_id,p_ingredient_id,v_revision,v_old.rate_satang,p_rate_satang,p_actor);
  return v_revision;
end;
$$;
revoke all on function public.pos118_set_ingredient_portion_rate_v1(uuid,uuid,uuid,uuid,bigint,integer) from public, anon, authenticated, service_role;
grant execute on function public.pos118_set_ingredient_portion_rate_v1(uuid,uuid,uuid,uuid,bigint,integer) to service_role;

-- Intended to be reused INSIDE a future create/edit transaction. The standalone
-- RPC merely returns a quote; its locks end when the RPC returns, so it is not
-- an authorization permit or a substitute for the write-time price guard.
create function public.pos118_quote_ingredient_portions_v1(
  p_tenant_id uuid, p_branch_id uuid, p_session_id uuid, p_actor uuid,
  p_shift_id uuid, p_product_id uuid, p_price_kind text, p_primary_ingredient_id uuid,
  p_selections jsonb, p_item_quantity integer, p_claimed_unit_price_satang bigint
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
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
  v_seen uuid[] := array[]::uuid[];
  v_product public.products%rowtype;
  v_base numeric;
  v_surcharge numeric := 0;
  v_unit numeric;
  v_portions jsonb := '[]'::jsonb;
  v_selection jsonb;
  v_ingredient uuid;
  v_count bigint;
  v_extra bigint;
  v_rate bigint;
  v_revision integer;
  v_recipe_count integer;
  v_recipe_distinct integer;
begin
  if p_tenant_id is distinct from '81c69db0-930a-4312-9319-80fcf61b4449'::uuid
    or p_branch_id is distinct from '98845064-c288-42ad-bf7c-80185e40c90b'::uuid
    or p_session_id is null or p_actor is null or p_shift_id is null
    or p_product_id is null or not(p_product_id=any(v_products))
  then raise exception 'PORTION_SCOPE_FORBIDDEN'; end if;
  -- Scope is derived from the authenticated server session, then revalidated
  -- against live session/device/actor/shift rows in the DB.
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
  if p_price_kind is null or p_price_kind not in ('regular','special') or
    p_item_quantity is null or p_item_quantity not between 1 and 999999999 or
    p_claimed_unit_price_satang is null or p_claimed_unit_price_satang not between 0 and 999999999999 or
    p_primary_ingredient_id is null or not(p_primary_ingredient_id=any(v_choices)) or
    jsonb_typeof(p_selections) is distinct from 'array'
  then raise exception 'PORTION_INVALID_SELECTION'; end if;
  if jsonb_array_length(p_selections) not between 1 and 7 then raise exception 'PORTION_INVALID_SELECTION'; end if;

  select * into v_product from public.products p where p.id=p_product_id
    and p.tenant_id=p_tenant_id and p.branch_id=p_branch_id and p.is_active and p.deleted_at is null
    and p.stock_deduction_mode='recipe_deduction' for share;
  if not found then raise exception 'PORTION_PRODUCT_UNAVAILABLE'; end if;
  if p_price_kind='special' then
    -- Match the existing live catalog-price trigger's numeric JSON rule.
    if jsonb_typeof(v_product.metadata->'special_price') is distinct from 'number'
      then raise exception 'PORTION_BASE_PRICE_UNAVAILABLE'; end if;
    v_base := round((v_product.metadata->>'special_price')::numeric,2)*100;
  else
    v_base := round(v_product.price,2)*100;
  end if;
  if v_base is null or v_base not between 0 and 999999999999 then raise exception 'PORTION_BASE_PRICE_UNAVAILABLE'; end if;

  -- Only the seven confirmed linked rows are choice ingredients. Fail closed
  -- if any is missing, duplicated, changes quantity/unit or is takeaway-only.
  perform 1 from public.recipes r join public.ingredients i on i.id=r.ingredient_id
    and i.tenant_id=r.tenant_id and i.branch_id=r.branch_id
    where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.product_id=p_product_id
      and r.ingredient_id=any(v_choices) order by r.ingredient_id for share of r,i;
  select count(*), count(distinct r.ingredient_id) into v_recipe_count,v_recipe_distinct
    from public.recipes r join public.ingredients i on i.id=r.ingredient_id
    and i.tenant_id=r.tenant_id and i.branch_id=r.branch_id
    where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id and r.product_id=p_product_id
      and r.ingredient_id=any(v_choices) and r.quantity_per_item=1 and r.applies_when_takeaway_only=false
      and i.base_unit='gram' and left(i.name,13)<>'__archived__:' and left(i.name,6)<>'STOCK:';
  if v_recipe_count<>7 or v_recipe_distinct<>7 or
    (select count(*) from public.recipes r where r.tenant_id=p_tenant_id and r.branch_id=p_branch_id
      and r.product_id=p_product_id and r.ingredient_id=any(v_choices))<>7
  then raise exception 'PORTION_RECIPE_CHANGED'; end if;

  for v_selection in select value from jsonb_array_elements(p_selections) order by value->>'ingredientId'
  loop
    if jsonb_typeof(v_selection) is distinct from 'object' then raise exception 'PORTION_INVALID_SELECTION'; end if;
    if (select count(*) from jsonb_object_keys(v_selection))<>2 or
      jsonb_typeof(v_selection->'ingredientId') is distinct from 'string' or
      jsonb_typeof(v_selection->'portions') is distinct from 'number' or
      not coalesce((v_selection->>'ingredientId')=any(v_choices::text[]),false) or
      not coalesce((v_selection->>'portions') ~ '^[1-9][0-9]{0,8}$',false)
    then raise exception 'PORTION_INVALID_SELECTION'; end if;
    v_ingredient := (v_selection->>'ingredientId')::uuid;
    v_count := (v_selection->>'portions')::bigint;
    if v_ingredient=any(v_seen) then raise exception 'PORTION_INVALID_SELECTION'; end if;
    v_seen := array_append(v_seen,v_ingredient);
    v_extra := v_count - case when v_ingredient=p_primary_ingredient_id then 1 else 0 end;
    select rate_satang,revision into v_rate,v_revision from public.pos118_ingredient_portion_rates
      where tenant_id=p_tenant_id and branch_id=p_branch_id and ingredient_id=v_ingredient for share;
    if v_extra>0 and v_rate is null then raise exception 'PORTION_RATE_UNSET'; end if;
    v_surcharge := v_surcharge + (v_extra::numeric*coalesce(v_rate,0));
    v_portions := v_portions || jsonb_build_array(jsonb_build_object(
      'ingredientId',v_ingredient,'portions',v_count,'includedPortions',v_count-v_extra,'extraPortions',v_extra,
      'rateSatang',v_rate,'rateRevision',coalesce(v_revision,0),'extraTotalSatang',v_extra::numeric*coalesce(v_rate,0),
      'quantityPerPortionGrams',1,'selectedQuantityPerItemGrams',v_count,'stockQuantityGrams',v_count*p_item_quantity::bigint));
  end loop;
  if not(p_primary_ingredient_id=any(v_seen)) then raise exception 'PORTION_INVALID_SELECTION'; end if;
  v_unit := v_base+v_surcharge;
  if v_unit<>p_claimed_unit_price_satang then raise exception 'PORTION_PRICE_MISMATCH'; end if;
  if v_unit not between 0 and 999999999999 or v_unit*p_item_quantity>999999999999
  then raise exception 'PORTION_PRICE_OUT_OF_RANGE'; end if;
  return jsonb_build_object('productId',p_product_id,'priceKind',p_price_kind,
    'primaryIngredientId',p_primary_ingredient_id,'basePriceSatang',v_base,'surchargeSatang',v_surcharge,
    'itemQuantity',p_item_quantity,'unitPriceSatang',v_unit,'lineTotalSatang',v_unit*p_item_quantity,
    'portions',v_portions);
end;
$$;
revoke all on function public.pos118_quote_ingredient_portions_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,jsonb,integer,bigint) from public, anon, authenticated, service_role;
grant execute on function public.pos118_quote_ingredient_portions_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,jsonb,integer,bigint) to service_role;
commit;
