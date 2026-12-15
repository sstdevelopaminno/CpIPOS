set local lock_timeout='3s';
set local statement_timeout='30s';
-- Atomic composition of guarded catalog save and audited reference cost.
create function public.rw_catalog_save_with_reference_cost_v1(
 p_tenant uuid,p_branch uuid,p_actor uuid,p_product uuid,p_expected_updated_at timestamptz,
 p_sku text,p_name text,p_category text,p_store_price numeric,p_online_price numeric,
 p_special_price numeric,p_wholesale_price numeric,p_recommended boolean,
 p_reference_cost numeric,p_sku_edit boolean,p_unit text default null
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $save$
declare v_saved jsonb; v_id uuid; v_revision timestamptz; v_request uuid:=gen_random_uuid();
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 if p_reference_cost is null or p_reference_cost<0 or p_reference_cost>9999999999.99 or p_reference_cost<>round(p_reference_cost,2) or p_sku_edit is null then raise exception 'RW_INVALID_CATALOG';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||v_request::text,0));
 if p_sku_edit then
  v_saved:=public.rw_catalog_edit_barcode_v1(p_tenant,p_branch,p_actor,p_product,p_expected_updated_at,p_sku,p_name,p_category,p_store_price,p_online_price,p_special_price,p_wholesale_price,p_recommended,p_unit);
 elsif p_unit is not null then
  v_saved:=public.rw_catalog_save_with_unit_v1(p_tenant,p_branch,p_actor,p_product,p_expected_updated_at,p_sku,p_name,p_category,p_store_price,p_online_price,p_special_price,p_wholesale_price,p_recommended,p_unit);
 else
  v_saved:=public.rw_catalog_save_v1(p_tenant,p_branch,p_actor,p_product,p_expected_updated_at,p_sku,p_name,p_category,p_store_price,p_online_price,p_special_price,p_wholesale_price,p_recommended);
 end if;
 v_id:=(v_saved->>'id')::uuid;v_revision:=(v_saved->>'updated_at')::timestamptz;
 perform public.rw_reference_cost_set_v1(p_tenant,p_branch,p_actor,v_id,v_request,v_revision,p_reference_cost);
 return v_saved||jsonb_build_object('reference_cost',p_reference_cost,'updated_at',(select updated_at from public.products where id=v_id and tenant_id=p_tenant and branch_id=p_branch));
end $save$;
revoke all on function public.rw_catalog_save_with_reference_cost_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean,numeric,boolean,text) from public,anon,authenticated;
grant execute on function public.rw_catalog_save_with_reference_cost_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean,numeric,boolean,text) to service_role;
