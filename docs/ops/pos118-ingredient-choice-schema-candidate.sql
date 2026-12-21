-- REVIEW CANDIDATE ONLY. Depends on pos118-ingredient-price-schema-candidate.sql.
-- Read only, no stock, order, payment or price writes.
begin;
create function public.pos118_ingredient_choices_v1(p_session_id uuid, p_product_id uuid)
returns table(ingredient_id uuid, name text, price_satang integer)
language sql stable security invoker set search_path = pg_catalog, public
as $fn$
  with eligible as materialized (
    select s.tenant_id,s.branch_id,pd.id as product_id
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
    join public.products pd on pd.id=p_product_id and pd.tenant_id=s.tenant_id
      and pd.branch_id=s.branch_id and pd.is_active is true
    where s.id=p_session_id and s.status='active' and s.revoked_at is null
      and s.expires_at>statement_timestamp()
      and s.tenant_id='81c69db0-930a-4312-9319-80fcf61b4449'::uuid
      and s.branch_id='98845064-c288-42ad-bf7c-80185e40c90b'::uuid
      and s.device_id='03af6b52-18e3-4a55-a480-8d10ba51d354'::uuid and s.device_code='POS-118'
      and s.role in ('owner','manager','staff')
      and exists (select 1 from public.user_branch_roles m
        where m.user_id=s.user_id and m.tenant_id=s.tenant_id and m.branch_id=s.branch_id and m.role::text=s.role)
  )
  -- A recipe variant can repeat the same ingredient. Deduplicate before the bound.
  select distinct i.id,i.name,q.price_satang
    from eligible e
    join public.recipes r on r.product_id=e.product_id and r.tenant_id=e.tenant_id and r.branch_id=e.branch_id
    join public.ingredients i on i.id=r.ingredient_id and i.tenant_id=e.tenant_id and i.branch_id=e.branch_id
      and not starts_with(lower(i.name),'stock:') and not starts_with(lower(i.name),'__archived__:')
    left join public.pos118_custom_ingredient_prices q on q.ingredient_id=i.id
      and q.tenant_id=e.tenant_id and q.branch_id=e.branch_id
  order by i.name,i.id limit 101;
$fn$;
revoke all on function public.pos118_ingredient_choices_v1(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.pos118_ingredient_choices_v1(uuid,uuid) to service_role;
commit;
