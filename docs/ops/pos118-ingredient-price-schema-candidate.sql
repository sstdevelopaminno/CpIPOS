-- REVIEW CANDIDATE ONLY. Do not execute in production until approved.
-- Additive storage in PRIMARY; no change to existing pricing/cost/order code.
begin;
create table public.pos118_custom_ingredient_prices (
  tenant_id uuid not null check (tenant_id = '81c69db0-930a-4312-9319-80fcf61b4449'::uuid),
  branch_id uuid not null check (branch_id = '98845064-c288-42ad-bf7c-80185e40c90b'::uuid),
  ingredient_id uuid primary key references public.ingredients(id) on delete cascade,
  price_satang integer not null check (price_satang between 0 and 9999999),
  updated_by uuid not null,
  updated_at timestamptz not null default statement_timestamp()
);
alter table public.pos118_custom_ingredient_prices enable row level security;
revoke all on table public.pos118_custom_ingredient_prices from public, anon, authenticated, service_role;
grant select, insert, update on table public.pos118_custom_ingredient_prices to service_role;

-- Guard even trusted service-role writes from pointing at another shop's ingredient.
create function public.pos118_ingredient_price_scope_guard() returns trigger
language plpgsql security invoker set search_path = pg_catalog, public
as $guard$
begin
  if not exists (select 1 from public.ingredients i
    where i.id=new.ingredient_id and i.tenant_id=new.tenant_id and i.branch_id=new.branch_id
      and not starts_with(lower(i.name),'stock:') and not starts_with(lower(i.name),'__archived__:')) then
    raise exception 'POS118_INGREDIENT_SCOPE_INVALID' using errcode='23514';
  end if;
  return new;
end;
$guard$;
revoke all on function public.pos118_ingredient_price_scope_guard() from public,anon,authenticated,service_role;
grant execute on function public.pos118_ingredient_price_scope_guard() to service_role;
create trigger pos118_ingredient_price_scope before insert or update
on public.pos118_custom_ingredient_prices for each row execute function public.pos118_ingredient_price_scope_guard();

-- The only application entry point is server-only. Null means read, never overwrite.
-- Authorization and upsert are one SQL statement/snapshot, not a client lookup
-- followed by a write. Exact scope, current role/session/device, and actual
-- ingredient are checked for every operation. No SECURITY DEFINER.
create function public.pos118_ingredient_price_manage_v1(
  p_session_id uuid, p_ingredient_id uuid, p_price_satang integer
) returns table(price_satang integer)
language sql volatile security invoker set search_path = pg_catalog, public
as $fn$
  with eligible as materialized (
    select s.tenant_id, s.branch_id, s.user_id, i.id as ingredient_id
    from public.pos_sessions s
    join public.users_profiles u on u.id=s.user_id and u.is_active is true and u.archived_at is null
    join public.tenants t on t.id=s.tenant_id and t.is_active is true
    join public.branches b on b.id=s.branch_id and b.tenant_id=s.tenant_id and b.is_active is true
    join public.branch_devices d on d.id=s.device_id and d.tenant_id=s.tenant_id
      and d.branch_id=s.branch_id and d.device_code=s.device_code
      and d.status='active' and d.is_active is true and d.is_locked is false
    join public.tenant_data_lifecycle l on l.tenant_id=s.tenant_id
      and l.data_home='primary' and l.migration_status='idle' and l.access_locked is false
    join public.tenant_subscription_runtime r on r.tenant_id=s.tenant_id
      and r.access_locked is false and (r.expires_at is null or r.expires_at>statement_timestamp())
    join lateral (
      select c.package_id from public.tenant_subscription_contracts c
      where c.tenant_id=s.tenant_id order by c.created_at desc, c.id desc limit 1
    ) c on true
    join public.subscription_packages p on p.id=c.package_id and lower(p.code)='custom' and p.is_active is true
    join public.ingredients i on i.id=p_ingredient_id and i.tenant_id=s.tenant_id and i.branch_id=s.branch_id
      and not starts_with(lower(i.name),'stock:') and not starts_with(lower(i.name),'__archived__:')
    where s.id=p_session_id and s.status='active' and s.revoked_at is null
      and s.expires_at>statement_timestamp()
      and s.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
      and s.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
      and s.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and s.device_code='POS-118'
      and s.role in ('owner','manager')
      and exists (select 1 from public.user_branch_roles m
        where m.user_id=s.user_id and m.tenant_id=s.tenant_id and m.branch_id=s.branch_id and m.role::text=s.role)
      and exists (select 1 from public.tenant_pos_menu_policies m
        where m.tenant_id=s.tenant_id and m.menu_key='main.more' and m.is_enabled is true)
      and exists (select 1 from public.tenant_pos_menu_policies m
        where m.tenant_id=s.tenant_id and m.menu_key='more.stock' and m.is_enabled is true)
      and (p_price_satang is null or p_price_satang between 0 and 9999999)
  ), saved as (
    insert into public.pos118_custom_ingredient_prices as q
      (tenant_id,branch_id,ingredient_id,price_satang,updated_by)
    select e.tenant_id,e.branch_id,e.ingredient_id,p_price_satang,e.user_id
      from eligible e where p_price_satang is not null
    on conflict (ingredient_id) do update
      set price_satang=excluded.price_satang, updated_by=excluded.updated_by, updated_at=statement_timestamp()
    where q.tenant_id=excluded.tenant_id and q.branch_id=excluded.branch_id
    returning q.price_satang
  )
  select saved.price_satang from saved
  union all
  select q.price_satang from eligible e
    left join public.pos118_custom_ingredient_prices q on q.ingredient_id=e.ingredient_id
      and q.tenant_id=e.tenant_id and q.branch_id=e.branch_id
    where p_price_satang is null;
$fn$;
revoke all on function public.pos118_ingredient_price_manage_v1(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.pos118_ingredient_price_manage_v1(uuid,uuid,integer) to service_role;
commit;
