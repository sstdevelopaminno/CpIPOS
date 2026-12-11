-- Called after pending and resolved openings have been created, before GL fixtures.
-- Roll back all portal-specific mock schema, identity and function changes.
savepoint rw_portal_pending_fixture;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('rw_fixture.actor',true),'')::uuid$$;
alter table public.users_profiles add column if not exists archived_at timestamptz;
alter table public.products add column if not exists name text not null default 'Synthetic product',
 add column if not exists category text,
 add column if not exists price numeric not null default 1,
 add column if not exists is_combo boolean not null default false;
create table public.product_media_assets(tenant_id uuid,branch_id uuid,product_id uuid,thumbnail_object_path text,display_object_path text);
-- Production authorization helper and function, captured read-only. auth.uid is synthetic.
CREATE OR REPLACE FUNCTION app.customer_portal_actor_can_manage(p_tenant_id uuid, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.users_profiles up
    join public.user_branch_roles ubr on ubr.user_id=up.id
    where up.id=(select auth.uid())
      and up.is_active=true
      and up.archived_at is null
      and ubr.tenant_id=p_tenant_id
      and (
        ubr.role::text='owner'
        or (
          ubr.role::text='manager'
          and (p_branch_id is null or ubr.branch_id=p_branch_id)
        )
      )
  );
$function$;
CREATE OR REPLACE FUNCTION public.customer_portal_products_v2(p_tenant_id uuid, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, branch_id uuid, sku text, name text, category text, price numeric, is_combo boolean, is_active boolean, stock_deduction_mode text, sell_unit text, thumbnail_object_path text, display_object_path text, available_quantity numeric, recipe_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := (select auth.uid());
  v_is_owner boolean := false;
begin
  if v_actor is null then
    raise exception using errcode='42501',message='customer_portal_unauthenticated';
  end if;

  if not app.customer_portal_actor_can_manage(p_tenant_id,p_branch_id) then
    raise exception using errcode='42501',message='customer_portal_forbidden';
  end if;

  select exists(
    select 1 from public.user_branch_roles ubr
    where ubr.user_id=v_actor and ubr.tenant_id=p_tenant_id and ubr.role::text='owner'
  ) into v_is_owner;

  if not v_is_owner and not exists(
    select 1 from public.user_branch_roles ubr
    where ubr.user_id=v_actor and ubr.tenant_id=p_tenant_id and ubr.role::text='manager'
      and (p_branch_id is null or ubr.branch_id=p_branch_id)
  ) then
    raise exception using errcode='42501',message='customer_portal_forbidden';
  end if;

  return query
  select
    p.id,
    p.branch_id,
    p.sku::text,
    p.name::text,
    p.category::text,
    p.price,
    p.is_combo,
    p.is_active,
    p.stock_deduction_mode::text,
    p.sell_unit::text,
    a.thumbnail_object_path::text,
    a.display_object_path::text,
    case
      when coalesce(rs.recipe_count,0)=0 then null
      else rs.available_quantity
    end as available_quantity,
    coalesce(rs.recipe_count,0)::bigint
  from public.products p
  left join public.product_media_assets a
    on a.tenant_id=p.tenant_id and a.branch_id=p.branch_id and a.product_id=p.id
  left join lateral (
    select
      count(*)::bigint as recipe_count,
      min(
        case
          when r.quantity_per_item > 0
          then floor(coalesce(i.quantity_on_hand,0) / r.quantity_per_item)
          else null
        end
      )::numeric as available_quantity
    from public.recipes r
    join public.ingredients i
      on i.id=r.ingredient_id and i.tenant_id=r.tenant_id and i.branch_id=r.branch_id
    where r.tenant_id=p.tenant_id and r.branch_id=p.branch_id and r.product_id=p.id
  ) rs on true
  where p.tenant_id=p_tenant_id
    and p.deleted_at is null
    and (p_branch_id is null or p.branch_id=p_branch_id)
    and (
      v_is_owner or exists(
        select 1 from public.user_branch_roles actor
        where actor.user_id=v_actor
          and actor.tenant_id=p.tenant_id
          and actor.branch_id=p.branch_id
          and actor.role::text='manager'
      )
    )
  order by p.is_active desc,p.name,p.sku;
end;
$function$;
revoke all on function public.customer_portal_products_v2(uuid,uuid) from public,anon;
grant execute on function public.customer_portal_products_v2(uuid,uuid) to authenticated,service_role;
-- Replace only the sellable projection; CREATE OR REPLACE must preserve ACL.
\ir ../rw-customer-portal-pending-cost-candidate.sql
do $$begin
 if has_function_privilege('anon','public.customer_portal_products_v2(uuid,uuid)','execute')
 or not has_function_privilege('authenticated','public.customer_portal_products_v2(uuid,uuid)','execute')
 or not has_function_privilege('service_role','public.customer_portal_products_v2(uuid,uuid)','execute') then raise exception 'RW_PORTAL_ACL';end if;
 if not exists(select 1 from public.ingredients where id='00000000-0000-0000-0000-000000000055' and quantity_on_hand=3)
 or not exists(select 1 from public.ingredients where id='00000000-0000-0000-0000-000000000056' and quantity_on_hand=5) then raise exception 'RW_PORTAL_FIXTURE_PHYSICAL';end if;
end$$;
set local role authenticated;
select set_config('rw_fixture.actor','00000000-0000-0000-0000-000000000031',true);
do $portal$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; 
begin
 if (select available_quantity from public.customer_portal_products_v2(t,b) where id='00000000-0000-0000-0000-000000000045') is distinct from 0::numeric
 or (select available_quantity from public.customer_portal_products_v2(t,b) where id='00000000-0000-0000-0000-000000000046') is distinct from 0::numeric then raise exception 'RW_PORTAL_PENDING_SELLABLE';end if;
 if (select available_quantity from public.customer_portal_products_v2(t,b) where id='00000000-0000-0000-0000-000000000043') is distinct from 9::numeric then raise exception 'RW_PORTAL_RESOLVED_REGRESSION';end if;
 if exists(select 1 from public.customer_portal_products_v2(t,null) where id='00000000-0000-0000-0000-000000000044') then raise exception 'RW_PORTAL_CROSS_TENANT';end if;
 begin perform * from public.customer_portal_products_v2('00000000-0000-0000-0000-000000000002',null);raise exception 'EXPECTED_FAILURE';exception when insufficient_privilege then null;end;
end $portal$;
select set_config('rw_fixture.actor','',true);
do $$begin
 begin perform * from public.customer_portal_products_v2('00000000-0000-0000-0000-000000000001',null);raise exception 'EXPECTED_FAILURE';exception when insufficient_privilege then null;end;
end$$;
reset role;
rollback to savepoint rw_portal_pending_fixture;
release savepoint rw_portal_pending_fixture;
select 'RW CUSTOMER PORTAL PENDING SELLABLE ZERO / PHYSICAL PRESERVED / RESOLVED / ACL / SCOPE PASSED (DISPOSABLE)';
