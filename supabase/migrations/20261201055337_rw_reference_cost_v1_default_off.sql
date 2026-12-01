set local lock_timeout='3s';
set local statement_timeout='30s';
-- Independent reference purchase cost, not stock valuation or historical COGS.
create function public.rw_reference_cost_set_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_product uuid,p_request uuid,p_expected_updated_at timestamptz,p_cost numeric)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $cost$
declare v_product public.products%rowtype;v_prior public.rw_warehouse_commands%rowtype;v_payload jsonb;v_result jsonb;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and catalog_enabled) then raise exception 'RW_CATALOG_NOT_ENABLED';end if;
 if p_request is null or p_expected_updated_at is null or p_cost is null or p_cost<0 or p_cost>9999999999.99 or p_cost<>round(p_cost,2) then raise exception 'RW_INVALID_REFERENCE_COST';end if;
 v_payload:=jsonb_build_object('operation','reference_cost','branch',p_branch,'product',p_product,'cost',p_cost,'expected_updated_at',p_expected_updated_at);
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_payload then raise exception 'RW_COST_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant and branch_id=p_branch and is_active and deleted_at is null for update;
 if not found or v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_COST_PRODUCT_CONFLICT';end if;
 update public.products set metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('rw_reference_unit_cost',p_cost),updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
 v_result:=jsonb_build_object('product_id',p_product,'reference_cost',p_cost,'previous_reference_cost',v_product.metadata->'rw_reference_unit_cost','duplicate_request',false);
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(p_tenant,p_request,p_actor,v_payload,v_result);
 return v_result;
end $cost$;
revoke all on function public.rw_reference_cost_set_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric) from public,anon,authenticated;
grant execute on function public.rw_reference_cost_set_v1(uuid,uuid,uuid,uuid,uuid,timestamptz,numeric) to service_role;
