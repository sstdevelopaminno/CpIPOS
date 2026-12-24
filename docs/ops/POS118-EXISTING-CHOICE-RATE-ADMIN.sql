-- Install only after reviewed CI and explicit production approval. No new table,
-- stock adjustment, payment, kitchen write, or change to existing price data.
begin;
-- Fail quickly rather than hold DDL locks on busy production order tables.
set local lock_timeout = '2s';
-- Existing order writers take a shared transaction lock *before* the catalog
-- price guard. Other orders can proceed concurrently. Rate editors use the
-- exclusive try-lock on the same key, so a cashier never waits behind another
-- cashier and an in-flight sale cannot be missed by the open-order check.
create or replace function public.pos118_choice_rate_order_lock_v1()
returns trigger
language plpgsql security invoker set search_path=pg_catalog, public as $$
begin
  perform pg_advisory_xact_lock_shared(hashtextextended('pos118-choice-rates:98845064-c288-42ad-bf7c-80185e40c90b',0));
  return new;
end $$;
revoke all on function public.pos118_choice_rate_order_lock_v1() from public, anon, authenticated;
grant execute on function public.pos118_choice_rate_order_lock_v1() to service_role;
-- WHEN excludes every other tenant and branch before invoking the trigger.
-- The aa_ prefix places the row lock before existing trg_* catalog guards.
create trigger aa_pos118_choice_rate_orders
before insert or update of status on public.orders for each row
when (new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid)
execute function public.pos118_choice_rate_order_lock_v1();
create trigger aa_pos118_choice_rate_order_items
before insert or update of order_id, product_id, quantity, unit_price, line_total on public.order_items for each row
when (new.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid and new.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid)
execute function public.pos118_choice_rate_order_lock_v1();
create or replace function public.pos118_existing_choice_rate_v1(
  p_session uuid, p_ingredient uuid, p_write boolean, p_rate integer, p_expected integer
) returns integer
language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  t constant uuid := '81c69db0-930a-4312-9319-80fcf61b4449';
  b constant uuid := '98845064-c288-42ad-bf7c-80185e40c90b';
  station constant uuid := '03af6b52-18e3-4a55-a480-8d10ba51d354';
  product_ids constant uuid[] := array['3e1cb8af-4106-4922-8566-0f2f7637a35e','137ea7f3-88e6-48a2-a327-4e9187db3ac8','f5635f3d-4a64-41c8-9f9b-b7198eaa6976','44932e7d-5c5e-44d2-a8d2-c610539b042f','4a0df799-ce20-4b6d-87d2-733545b574c2','8ec4db72-dbd8-4546-bcc4-0bd03ed2dc84','dc9da1b2-f2f3-43a1-b210-579cd5d8862f','4a938dae-8866-44ae-8fcb-e58a41ee353e']::uuid[];
  ingredient_ids constant uuid[] := array['e14a2fee-37ca-465f-82c7-686ec7b362c6','f17d5446-abdf-4ad2-a64e-c02c4df7acc2','59072ed3-c403-4dc2-918c-c9731633945e','350d37d3-f17b-452d-965a-d6503901bcec','544ada52-15fb-492d-8ff2-2bd74fda6443','a9611df7-dd38-45e0-a763-9ee9d1ab328b','2bb05d57-628a-4bb7-9e9e-69872dcef69a']::uuid[];
  g_ids uuid[]; g uuid; product uuid; n integer; opt uuid;
  current_rate integer; rate_low numeric; rate_high numeric; row_count integer;
  prefix text := 'POS118_EXTRA:' || p_ingredient::text || ':';
begin
  if p_session is null or p_ingredient is null or not p_ingredient = any(ingredient_ids) or p_write is null
    or (p_write and (p_rate is null or p_rate not between 0 and 100000))
    or not exists (
      select 1 from public.pos_sessions s join public.user_branch_roles r
        on r.tenant_id=s.tenant_id and r.branch_id=s.branch_id and r.user_id=s.user_id
      where s.id=p_session and s.tenant_id=t and s.branch_id=b and s.device_id=station
        and s.status='active' and s.expires_at>now() and s.role in ('owner','manager')
        and r.role in ('owner','manager')
    ) or (select count(*) from public.branch_devices where tenant_id=t and branch_id=b and is_active)<>1
    or not exists(select 1 from public.branch_devices where id=station and tenant_id=t and branch_id=b and device_code='POS-118' and is_active and status='active')
  then raise exception 'RATE_FORBIDDEN'; end if;

  -- Serialize only explicit edits for this fixed branch. Read-only loads never
  -- take this lock. All changes to the 8 groups are in one transaction.
  if p_write and not pg_try_advisory_xact_lock(hashtextextended('pos118-choice-rates:'||b::text,0))
  then raise exception 'RATE_OPEN_ORDERS'; end if;
  if (select count(*) from public.ingredients where tenant_id=t and branch_id=b and id=any(ingredient_ids) and base_unit='gram')<>7
    or (select count(*) from public.products where tenant_id=t and branch_id=b and id=any(product_ids) and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction')<>8
  then raise exception 'RATE_CONFIG'; end if;
  foreach product in array product_ids loop
    if (select count(*) from public.recipes where tenant_id=t and branch_id=b and product_id=product)<>7
      or (select count(distinct ingredient_id) from public.recipes where tenant_id=t and branch_id=b and product_id=product and ingredient_id=any(ingredient_ids) and quantity_per_item=1 and not applies_when_takeaway_only)<>7
      or (select count(*) from public.product_modifier_groups where tenant_id=t and branch_id=b and product_id=product and is_active)<>2
      or (select count(*) from public.product_modifier_groups where tenant_id=t and branch_id=b and product_id=product and is_active and name='POS118_NOODLE_FIRST' and selection_type='single' and is_required and min_select=1 and max_select=1)<>1
      or (select count(*) from public.product_modifier_groups where tenant_id=t and branch_id=b and product_id=product and is_active and name='POS118_NOODLE_EXTRA' and selection_type='multiple' and not is_required and min_select=0 and max_select=7)<>1
    then raise exception 'RATE_CONFIG'; end if;
  end loop;
  select array_agg(id order by product_id) into g_ids from public.product_modifier_groups
    where tenant_id=t and branch_id=b and product_id=any(product_ids) and is_active and name='POS118_NOODLE_EXTRA';
  -- Existing options are all-or-nothing: one option for every 1..23 extra
  -- count in each group. Validate existing links before changing any price.
  select count(*) into row_count from public.product_modifier_options o
    where o.tenant_id=t and o.branch_id=b and o.group_id=any(g_ids) and starts_with(o.name,prefix);
  if row_count not in (0,184) then raise exception 'RATE_CONFIG'; end if;
  if row_count=184 then
    if exists (
      select 1 from unnest(g_ids) as groups(gid) cross join generate_series(1,23) as counts(qty)
      left join public.product_modifier_options o on o.tenant_id=t and o.branch_id=b and o.group_id=groups.gid and o.name=prefix||counts.qty::text
      group by groups.gid,counts.qty
      having count(o.id)<>1 or not coalesce(bool_and(o.is_active),false)
    ) or exists (
      select 1 from public.product_modifier_options o
      left join public.product_modifier_option_ingredients d on d.option_id=o.id
      where o.tenant_id=t and o.branch_id=b and o.group_id=any(g_ids) and starts_with(o.name,prefix)
      group by o.id,o.name
      having count(d.id)<>1 or not coalesce(bool_and(d.tenant_id=t and d.branch_id=b and d.ingredient_id=p_ingredient and d.quantity_delta_per_item=substring(o.name from length(prefix)+1)::integer),false)
    ) then raise exception 'RATE_CONFIG'; end if;
    select min(o.price_delta*100/substring(o.name from length(prefix)+1)::integer),
      max(o.price_delta*100/substring(o.name from length(prefix)+1)::integer)
      into rate_low,rate_high from public.product_modifier_options o
      where o.tenant_id=t and o.branch_id=b and o.group_id=any(g_ids) and starts_with(o.name,prefix);
    if rate_low is null or rate_low<>rate_high or rate_low<>trunc(rate_low) or rate_low not between 0 and 100000
    then raise exception 'RATE_CONFIG'; end if;
    current_rate := rate_low::integer;
  end if;
  if not p_write then return current_rate; end if;
  if current_rate is distinct from p_expected then raise exception 'RATE_CONFLICT'; end if;
  if current_rate is not distinct from p_rate then return current_rate; end if;
  -- Protect unpaid/in-flight kitchen bills: do not rewrite prices on an
  -- existing draft, queued or preparing order. The normal order RPC still
  -- validates the authoritative option prices on every new transaction.
  if exists(select 1 from public.orders where tenant_id=t and branch_id=b and (status in ('draft','queued','preparing') or (status='completed' and order_type='dine_in' and payment_completed_at is null)))
  then raise exception 'RATE_OPEN_ORDERS'; end if;
  if row_count=184 then
    update public.product_modifier_options o set price_delta=(p_rate::numeric/100)*substring(o.name from length(prefix)+1)::integer,
      updated_at=now()
      where o.tenant_id=t and o.branch_id=b and o.group_id=any(g_ids) and starts_with(o.name,prefix);
  else
    foreach g in array g_ids loop
      for n in 1..23 loop
        insert into public.product_modifier_options(tenant_id,branch_id,group_id,name,price_delta)
          values(t,b,g,prefix||n::text,(p_rate::numeric/100)*n) returning id into opt;
        insert into public.product_modifier_option_ingredients(tenant_id,branch_id,option_id,ingredient_id,quantity_delta_per_item)
          values(t,b,opt,p_ingredient,n);
      end loop;
    end loop;
  end if;
  return p_rate;
end $$;
revoke all on function public.pos118_existing_choice_rate_v1(uuid,uuid,boolean,integer,integer) from public, anon, authenticated;
grant execute on function public.pos118_existing_choice_rate_v1(uuid,uuid,boolean,integer,integer) to service_role;
commit;
