-- Candidate: scoped retirement, serialize with checkout and retain ledger.
begin;
create or replace function public.recycling_retire_materials_guarded(p_tenant_id uuid,p_branch_id uuid,p_ids uuid[],p_skip_stock boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_ids uuid[]; v_eligible uuid[]; v_blocked uuid[]; v_deleted uuid[];
begin
 if p_ids is null or cardinality(p_ids) not between 1 and 1000 or p_skip_stock is null then raise exception 'recycling_delete_invalid_ids'; end if;
 select array_agg(id order by id) into v_ids from (
   select id from public.products where tenant_id=p_tenant_id and branch_id=p_branch_id
   and id=any(p_ids) and is_active and deleted_at is null
   and metadata->>'business_mode'='recycling' order by id for update
 ) locked;
 if coalesce(cardinality(v_ids),0)<>cardinality(p_ids) then raise exception 'recycling_material_list_changed'; end if;
 select coalesce(array_agg(id order by id) filter(where not blocked),'{}'::uuid[]),
 coalesce(array_agg(id order by id) filter(where blocked),'{}'::uuid[]) into v_eligible,v_blocked
 from (select ids.id,exists(select 1 from public.recycling_stock_balances b
 where b.tenant_id=p_tenant_id and b.branch_id=p_branch_id and b.product_id=ids.id
 and (b.quantity_base is distinct from 0 or b.carrying_cost_minor is distinct from 0)) as blocked
 from unnest(v_ids) as ids(id)) classified;
 if cardinality(v_blocked)>0 and not p_skip_stock then raise exception 'recycling_material_has_stock'; end if;
 with changed as (
 update public.products set is_active=false,deleted_at=now()
 where tenant_id=p_tenant_id and branch_id=p_branch_id and id=any(v_eligible)
 and is_active and deleted_at is null and metadata->>'business_mode'='recycling' returning id
 ) select coalesce(array_agg(id order by id),'{}'::uuid[]) into v_deleted from changed;
 if cardinality(v_deleted)<>cardinality(v_eligible) then raise exception 'recycling_material_list_changed'; end if;
 return jsonb_build_object('deleted_ids',v_deleted,'retained_ids',v_blocked);
end; $$;
revoke all on function public.recycling_retire_materials_guarded(uuid,uuid,uuid[],boolean) from public,anon,authenticated;
grant execute on function public.recycling_retire_materials_guarded(uuid,uuid,uuid[],boolean) to service_role;
commit;
