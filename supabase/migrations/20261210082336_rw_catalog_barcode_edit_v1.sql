-- Release candidate, not yet installed. Apply this single reviewed migration only.
-- No product data updates, role expansion or stock posting at installation.
set local lock_timeout='3s';
set local statement_timeout='30s';
create function public.rw_catalog_edit_barcode_v1(
 p_tenant uuid,p_branch uuid,p_actor uuid,p_product uuid,p_expected_updated_at timestamptz,
 p_sku text,p_name text,p_category text,p_store_price numeric,p_online_price numeric,
 p_special_price numeric,p_wholesale_price numeric,p_recommended boolean,p_unit text default null
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $edit$
declare v_product public.products%rowtype;v_ingredient uuid;v_role text;v_result jsonb;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and catalog_enabled) then raise exception 'RW_CATALOG_NOT_ENABLED';end if;
 if p_product is null or p_expected_updated_at is null or p_sku is null or p_sku !~ '^[A-Z0-9][A-Z0-9._-]{0,39}$' then raise exception 'RW_INVALID_CATALOG';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into v_product from public.products where id=p_product and tenant_id=p_tenant and branch_id=p_branch and is_active and deleted_at is null for update;
 if not found or v_product.updated_at is distinct from p_expected_updated_at then raise exception 'RW_CATALOG_CONFLICT';end if;
 if p_sku is distinct from v_product.sku then
  if exists(select 1 from public.products where tenant_id=p_tenant and branch_id=p_branch and upper(sku)=p_sku and id<>p_product) then raise exception 'RW_DUPLICATE_SKU';end if;
  select i.id into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
   where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece' and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
  if not found or (select count(*) from public.recipes where product_id=p_product)<>1 or (select count(*) from public.recipes where ingredient_id=v_ingredient)<>1 then raise exception 'RW_MAPPING_REVIEW';end if;
  -- First release permits correction before transactional use. Existing sales and
  -- SKU-keyed warehouse histories require a separately reviewed identity workflow.
  if v_product.metadata->>'rw_opening_valuation_status'='pending_cost'
    or exists(select 1 from public.stock_movements where ingredient_id=v_ingredient)
    or exists(select 1 from public.order_items where product_id=p_product)
    -- Native desktop receipts may not be represented in canonical order_items.
    -- A branch with desktop order history needs reconciliation before re-keying.
    or exists(select 1 from public.desktop_sales_orders where tenant_id=p_tenant and branch_id=p_branch)
    -- Fail closed if balance or valuation was initialized but history was purged.
    or exists(select 1 from public.ingredients where id=v_ingredient and (quantity_on_hand<>0 or avg_unit_cost<>0))
    or exists(select 1 from public.rw_warehouse_balances where tenant_id=p_tenant and upper(sku) in (upper(v_product.sku),p_sku))
    or exists(select 1 from public.rw_warehouse_ledger where tenant_id=p_tenant and upper(sku) in (upper(v_product.sku),p_sku))
    or exists(select 1 from public.rw_warehouse_transfer_lines where tenant_id=p_tenant and (destination_product_id=p_product or destination_ingredient_id=v_ingredient or upper(sku) in (upper(v_product.sku),p_sku)))
    or exists(select 1 from public.rw_verified_purchase_lines where tenant_id=p_tenant and upper(sku) in (upper(v_product.sku),p_sku))
    or exists(select 1 from public.rw_purchase_order_lines where tenant_id=p_tenant and upper(sku) in (upper(v_product.sku),p_sku))
  then raise exception 'RW_BARCODE_HISTORY_REVIEW';end if;
 end if;
 -- Reuse existing canonical validation and edit path in the same transaction.
 -- Pass the existing SKU until the remaining product fields have been validated.
 if p_unit is null then
  v_result:=public.rw_catalog_save_v1(p_tenant,p_branch,p_actor,p_product,p_expected_updated_at,v_product.sku,p_name,p_category,p_store_price,p_online_price,p_special_price,p_wholesale_price,p_recommended);
 else
  v_result:=public.rw_catalog_save_with_unit_v1(p_tenant,p_branch,p_actor,p_product,p_expected_updated_at,v_product.sku,p_name,p_category,p_store_price,p_online_price,p_special_price,p_wholesale_price,p_recommended,p_unit);
 end if;
 if p_sku is distinct from v_product.sku then
  select role::text into v_role from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role in ('owner','manager') order by case when role='owner' then 0 else 1 end limit 1;
  if v_role is null then raise exception 'RW_FORBIDDEN';end if;
  update public.products set sku=p_sku,updated_at=clock_timestamp() where id=p_product and tenant_id=p_tenant and branch_id=p_branch;
  insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,before_data,after_data)
   values(p_tenant,p_branch,p_actor,v_role,'rw_catalog_barcode_edit','products',p_product,jsonb_build_object('ingredient_id',v_ingredient),jsonb_build_object('sku',v_product.sku),jsonb_build_object('sku',p_sku));
 end if;
 return (select jsonb_build_object('id',id,'sku',sku,'updated_at',updated_at,'sell_unit',sell_unit) from public.products where id=p_product and tenant_id=p_tenant and branch_id=p_branch);
end $edit$;
revoke all on function public.rw_catalog_edit_barcode_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_catalog_edit_barcode_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean,text) to service_role;
