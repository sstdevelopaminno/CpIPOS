-- Disposable-only patch based on the observed production function definition.
-- Preserve existing signature, auth, search_path and return contract.
-- This is NOT a production migration. Fixture installs original then replaces it.
do $$begin
 if current_database()<>'rw_warehouse_test' or inet_server_addr() is null
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-opening-gl-disposable-v1'
 then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
end$$;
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
      -- Counted physical stock is not available for sale while cost is pending.
      when p.metadata->>'rw_opening_valuation_status'='pending_cost'
        or exists (
          select 1 from public.rw_quantity_only_openings_v1 o
          where o.product_id=p.id and o.tenant_id=p.tenant_id and o.branch_id=p.branch_id
            and not exists (
              select 1 from public.rw_quantity_only_resolutions_v1 z
              where z.product_id=o.product_id and z.ingredient_id=o.ingredient_id
                and z.tenant_id=o.tenant_id and z.branch_id=o.branch_id
            )
        ) then 0::numeric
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
