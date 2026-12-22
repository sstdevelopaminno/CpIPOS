-- Only synthetic schema/routine definitions; no production records or credentials.
-- Reproduce the exact inspected pre-change RPC bodies for drift-guard testing.
DO $$ BEGIN IF current_database() <> 'rw_warehouse_test' THEN RAISE EXCEPTION 'DISPOSABLE_DATABASE_REQUIRED'; END IF; END $$;
CREATE OR REPLACE FUNCTION public.rw_bulk_catalog_save_v1(p_tenant uuid, p_branch uuid, p_actor uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_row jsonb; v_result jsonb:='[]'::jsonb; v_index integer:=0; v_message text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 if p_rows is null or jsonb_typeof(p_rows)<>'array' then raise exception 'RW_INVALID_CATALOG';end if;
 if jsonb_array_length(p_rows) not between 1 and 50 then raise exception 'RW_INVALID_CATALOG';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 for v_row in select value from jsonb_array_elements(p_rows) loop
  v_index:=v_index+1;
  begin
   if jsonb_typeof(v_row)<>'object' then raise exception 'RW_INVALID_CATALOG';end if;
   if not (v_row ?& array['sku','name','category','storePrice','onlinePrice','specialPrice','wholesalePrice','recommended']) or (select count(*) from jsonb_object_keys(v_row))<>8 then raise exception 'RW_INVALID_CATALOG';end if;
   if jsonb_typeof(v_row->'sku')<>'string' or jsonb_typeof(v_row->'name')<>'string' or jsonb_typeof(v_row->'category')<>'string' or jsonb_typeof(v_row->'storePrice')<>'number' or jsonb_typeof(v_row->'recommended')<>'boolean' or jsonb_typeof(v_row->'onlinePrice') not in ('number','null') or jsonb_typeof(v_row->'specialPrice') not in ('number','null') or jsonb_typeof(v_row->'wholesalePrice') not in ('number','null') then raise exception 'RW_INVALID_CATALOG';end if;
   v_result:=v_result||jsonb_build_array(public.rw_catalog_save_v1(p_tenant,p_branch,p_actor,null,null,v_row->>'sku',v_row->>'name',v_row->>'category',(v_row->>'storePrice')::numeric,(v_row->>'onlinePrice')::numeric,(v_row->>'specialPrice')::numeric,(v_row->>'wholesalePrice')::numeric,(v_row->>'recommended')::boolean));
  exception when others then
   v_message:=sqlerrm;
   if sqlstate='23505' then v_message:='RW_DUPLICATE_SKU';end if;
   if v_message not in ('RW_FORBIDDEN','FORBIDDEN_PROCUREMENT','RW_THB_REQUIRED','RW_CATALOG_NOT_ENABLED','RW_INVALID_CATALOG','RW_DUPLICATE_SKU','RW_DUPLICATE_NAME','RW_LIFECYCLE_NOT_ELIGIBLE') then v_message:='RW_CATALOG_UNAVAILABLE';end if;
   raise exception using message=v_message,detail=v_index::text;
  end;
 end loop;
 return v_result;
end $function$;
REVOKE ALL ON FUNCTION public.rw_bulk_catalog_save_v1(uuid,uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rw_bulk_catalog_save_v1(uuid,uuid,uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.rw_bulk_catalog_save_with_unit_v1(p_tenant uuid, p_branch uuid, p_actor uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_row jsonb; v_result jsonb:='[]'::jsonb; v_index integer:=0; v_message text;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 if p_rows is null or jsonb_typeof(p_rows)<>'array' then raise exception 'RW_INVALID_CATALOG';end if;
 if jsonb_array_length(p_rows) not between 1 and 50 then raise exception 'RW_INVALID_CATALOG';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 for v_row in select value from jsonb_array_elements(p_rows) loop
  v_index:=v_index+1;
  begin
   if jsonb_typeof(v_row)<>'object' then raise exception 'RW_INVALID_CATALOG';end if;
   if not (v_row ?& array['sku','name','category','storePrice','onlinePrice','specialPrice','wholesalePrice','recommended']) or (select count(*) from jsonb_object_keys(v_row-'sellUnit'))<>8 or (v_row?'sellUnit' and jsonb_typeof(v_row->'sellUnit')<>'string') then raise exception 'RW_INVALID_CATALOG';end if;
   if jsonb_typeof(v_row->'sku')<>'string' or jsonb_typeof(v_row->'name')<>'string' or jsonb_typeof(v_row->'category')<>'string' or jsonb_typeof(v_row->'storePrice')<>'number' or jsonb_typeof(v_row->'recommended')<>'boolean' or jsonb_typeof(v_row->'onlinePrice') not in ('number','null') or jsonb_typeof(v_row->'specialPrice') not in ('number','null') or jsonb_typeof(v_row->'wholesalePrice') not in ('number','null') then raise exception 'RW_INVALID_CATALOG';end if;
   v_result:=v_result||jsonb_build_array(public.rw_catalog_save_with_unit_v1(p_tenant,p_branch,p_actor,null,null,v_row->>'sku',v_row->>'name',v_row->>'category',(v_row->>'storePrice')::numeric,(v_row->>'onlinePrice')::numeric,(v_row->>'specialPrice')::numeric,(v_row->>'wholesalePrice')::numeric,(v_row->>'recommended')::boolean,coalesce(v_row->>'sellUnit','ชิ้น')));
  exception when others then
   v_message:=sqlerrm;
   if sqlstate='23505' then v_message:='RW_DUPLICATE_SKU';end if;
   if v_message not in ('RW_FORBIDDEN','FORBIDDEN_PROCUREMENT','RW_THB_REQUIRED','RW_CATALOG_NOT_ENABLED','RW_INVALID_CATALOG','RW_UNIT_UNKNOWN','RW_DUPLICATE_SKU','RW_DUPLICATE_NAME','RW_LIFECYCLE_NOT_ELIGIBLE') then v_message:='RW_CATALOG_UNAVAILABLE';end if;
   raise exception using message=v_message,detail=v_index::text;
  end;
 end loop;
 return v_result;
end $function$;
REVOKE ALL ON FUNCTION public.rw_bulk_catalog_save_with_unit_v1(uuid,uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rw_bulk_catalog_save_with_unit_v1(uuid,uuid,uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.rw_catalog_batch_import_opening_v1(t uuid, b uuid, a uuid, n text, rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v public.rw_catalog_batches_v1%rowtype; result jsonb; ids uuid[]; x jsonb; i integer:=0; q numeric; c numeric; movement jsonb; catalog_rows jsonb;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_catalog_batch_scope_v1(t,b,a);
 perform public.rw_require_live_actor_v1(t,b,a,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled) then raise exception 'RW_BRANCH_STOCK_NOT_ENABLED';end if;
 if n is null or n !~ '^RWB-[0-9]{12}$' or rows is null or jsonb_typeof(rows)<>'array' or jsonb_array_length(rows) not between 1 and 50 then raise exception 'RW_BATCH_INVALID';end if;
 select * into v from public.rw_catalog_batches_v1 where tenant_id=t and branch_id=b and batch_no=n for update;
 if not found or v.kind<>'template' or v.created_by<>a then raise exception 'RW_BATCH_SCOPE';end if;
 if v.import_result is not null then
  if v.import_rows is distinct from rows then raise exception 'RW_BATCH_CONFLICT';end if;
  return jsonb_build_object('batchNo',n,'products',v.import_result);
 end if;
 if not exists(select 1 from jsonb_array_elements(rows) e where e.value?'openingQuantity') then raise exception 'RW_INVALID_OPENING_STOCK';end if;
 for x in select value from jsonb_array_elements(rows) loop
  i:=i+1;
  if jsonb_typeof(x)<>'object' then raise exception using message='RW_INVALID_OPENING_STOCK',detail=i::text;end if;
  if x?'openingQuantity' or x?'openingUnitCost' then
   if jsonb_typeof(x->'openingQuantity') is distinct from 'number' or jsonb_typeof(x->'openingUnitCost') is distinct from 'number' or jsonb_typeof(x->'sellUnit') is distinct from 'string' then raise exception using message='RW_INVALID_OPENING_STOCK',detail=i::text;end if;
   q:=(x->>'openingQuantity')::numeric;c:=(x->>'openingUnitCost')::numeric;
   if q<1 or q>999999999 or q<>trunc(q) or c<=0 or c>9999999999.99 or c<>round(c,2) then raise exception using message='RW_INVALID_OPENING_STOCK',detail=i::text;end if;
  end if;
 end loop;
 select jsonb_agg(e.value-'openingQuantity'-'openingUnitCost' order by e.ordinality) into catalog_rows from jsonb_array_elements(rows) with ordinality e(value,ordinality);
 result:=public.rw_bulk_catalog_save_with_unit_v1(t,b,a,catalog_rows);
 select array_agg((e.value->>'id')::uuid order by e.ordinality) into ids from jsonb_array_elements(result) with ordinality e(value,ordinality);
 if cardinality(ids) is distinct from jsonb_array_length(rows) or array_position(ids,null) is not null then raise exception 'RW_BATCH_RESULT';end if;
 i:=0;
 for x in select value from jsonb_array_elements(rows) loop
  i:=i+1;
  if x?'openingQuantity' then
   movement:=public.rw_live_branch_stock_adjust_v1(t,b,ids[i],a,gen_random_uuid(),a,'opening_balance',(x->>'openingQuantity')::integer,(x->>'openingUnitCost')::numeric,'SESSION_AUTHORIZED_CSV_OPENING_BALANCE','catalog-template:'||n||':row:'||i::text);
   result:=jsonb_set(result,array[(i-1)::text,'openingMovement'],movement,true);
  end if;
 end loop;
 update public.rw_catalog_batches_v1 set product_ids=ids,import_rows=rows,import_result=result,imported_at=clock_timestamp() where id=v.id;
 return jsonb_build_object('batchNo',n,'products',result);
end $function$;
REVOKE ALL ON FUNCTION public.rw_catalog_batch_import_opening_v1(uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rw_catalog_batch_import_opening_v1(uuid,uuid,uuid,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.rw_catalog_batch_scope_v1(t uuid, b uuid, a uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
 if current_user<>'service_role' or t is null or b is null or a is null then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(t,b,a,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b and stage='readiness' and catalog_enabled) then raise exception 'RW_CATALOG_NOT_ENABLED';end if;
end $function$;
REVOKE ALL ON FUNCTION public.rw_catalog_batch_scope_v1(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rw_catalog_batch_scope_v1(uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.rw_catalog_edit_barcode_v1(p_tenant uuid, p_branch uuid, p_actor uuid, p_product uuid, p_expected_updated_at timestamp with time zone, p_sku text, p_name text, p_category text, p_store_price numeric, p_online_price numeric, p_special_price numeric, p_wholesale_price numeric, p_recommended boolean, p_unit text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
  -- Ingredient-keyed stock movements and balances remain attached to the same IDs.
  -- Keep sales, desktop and SKU-keyed warehouse history fences intact.
  if v_product.metadata->>'rw_opening_valuation_status'='pending_cost'
    or exists(select 1 from public.order_items where product_id=p_product)
    -- Native desktop receipts may not be represented in canonical order_items.
    -- A branch with desktop order history needs reconciliation before re-keying.
    or exists(select 1 from public.desktop_sales_orders where tenant_id=p_tenant and branch_id=p_branch)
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
   values(p_tenant,p_branch,p_actor,v_role,'rw_catalog_barcode_edit','products',p_product,jsonb_build_object('ingredient_id',v_ingredient,'stock_identity_preserved',true),jsonb_build_object('sku',v_product.sku),jsonb_build_object('sku',p_sku));
 end if;
 return (select jsonb_build_object('id',id,'sku',sku,'updated_at',updated_at,'sell_unit',sell_unit) from public.products where id=p_product and tenant_id=p_tenant and branch_id=p_branch);
end $function$;
REVOKE ALL ON FUNCTION public.rw_catalog_edit_barcode_v1(uuid,uuid,uuid,uuid,timestamp with time zone,text,text,text,numeric,numeric,numeric,numeric,boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rw_catalog_edit_barcode_v1(uuid,uuid,uuid,uuid,timestamp with time zone,text,text,text,numeric,numeric,numeric,numeric,boolean,text) TO service_role;

CREATE OR REPLACE FUNCTION public.rw_catalog_save_v1(p_tenant uuid, p_branch uuid, p_actor uuid, p_product uuid, p_expected_updated_at timestamp with time zone, p_sku text, p_name text, p_category text, p_store_price numeric, p_online_price numeric, p_special_price numeric, p_wholesale_price numeric, p_recommended boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_id uuid; v_ingredient uuid; v_product public.products%rowtype; v_meta jsonb;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and catalog_enabled) then raise exception 'RW_CATALOG_NOT_ENABLED';end if;
 if p_sku is null or p_sku !~ '^[A-Z0-9][A-Z0-9._-]{0,39}$' or p_name is null or length(btrim(p_name)) not between 1 and 120 or p_category is null or length(btrim(p_category)) not between 1 and 80 or p_recommended is null or p_store_price is null or (p_product is null)<>(p_expected_updated_at is null) then raise exception 'RW_INVALID_CATALOG';end if;
 if exists(select 1 from unnest(array[p_store_price,p_online_price,p_special_price,p_wholesale_price]) as x where x is not null and (x<0 or x>9999999999.99 or x<>round(x,2))) then raise exception 'RW_INVALID_CATALOG';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 if exists(select 1 from public.products where tenant_id=p_tenant and branch_id=p_branch and upper(sku)=p_sku and id is distinct from p_product) then raise exception 'RW_DUPLICATE_SKU';end if;
 if exists(select 1 from public.products where tenant_id=p_tenant and branch_id=p_branch and lower(btrim(name))=lower(btrim(p_name)) and is_active and deleted_at is null and id is distinct from p_product) then raise exception 'RW_DUPLICATE_NAME';end if;
 if p_product is not null then
  select * into v_product from public.products where tenant_id=p_tenant and branch_id=p_branch and id=p_product and is_active and deleted_at is null for update;
  if not found or v_product.updated_at is distinct from p_expected_updated_at or v_product.sku is distinct from p_sku then raise exception 'RW_CATALOG_CONFLICT';end if;
  if v_product.stock_deduction_mode<>'recipe_deduction' or (select count(*) from public.recipes where product_id=p_product)<>1 or not exists(select 1 from public.recipes r join public.ingredients i on i.id=r.ingredient_id where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece' and i.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only and (select count(*) from public.recipes where ingredient_id=i.id)=1) then raise exception 'RW_MAPPING_REVIEW';end if;
 end if;
 v_meta:= (coalesce(v_product.metadata,'{}'::jsonb)-'special_price'-'recommended')||jsonb_build_object('is_recommended',p_recommended,'rw_online_price',p_online_price,'rw_wholesale_price',p_wholesale_price);
 if p_special_price is not null then v_meta:=v_meta||jsonb_build_object('special_price',p_special_price);end if;
 insert into public.product_categories(tenant_id,branch_id,name,created_by) values(p_tenant,p_branch,btrim(p_category),p_actor) on conflict(tenant_id,branch_id,name) do nothing;
 if p_product is null then
  v_id:=gen_random_uuid();v_ingredient:=gen_random_uuid();
  insert into public.products(id,tenant_id,branch_id,sku,name,category,price,sell_unit,stock_deduction_mode,metadata) values(v_id,p_tenant,p_branch,p_sku,btrim(p_name),btrim(p_category),p_store_price,'ชิ้น','recipe_deduction',v_meta);
  insert into public.ingredients(id,tenant_id,branch_id,name,base_unit,quantity_on_hand,avg_unit_cost,reorder_level) values(v_ingredient,p_tenant,p_branch,'STOCK:'||p_sku||':'||v_id::text,'piece',0,0,0);
  insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item,applies_when_takeaway_only) values(p_tenant,p_branch,v_id,v_ingredient,1,false);
 else
  v_id:=p_product;
  update public.products set name=btrim(p_name),category=btrim(p_category),price=p_store_price,metadata=v_meta,updated_at=now() where id=v_id and tenant_id=p_tenant and branch_id=p_branch;
 end if;
 return (select jsonb_build_object('id',id,'sku',sku,'updated_at',updated_at) from public.products where id=v_id and tenant_id=p_tenant and branch_id=p_branch);
end $function$;
REVOKE ALL ON FUNCTION public.rw_catalog_save_v1(uuid,uuid,uuid,uuid,timestamp with time zone,text,text,text,numeric,numeric,numeric,numeric,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rw_catalog_save_v1(uuid,uuid,uuid,uuid,timestamp with time zone,text,text,text,numeric,numeric,numeric,numeric,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.rw_catalog_save_with_unit_v1(p_tenant uuid, p_branch uuid, p_actor uuid, p_product uuid, p_expected_updated_at timestamp with time zone, p_sku text, p_name text, p_category text, p_store_price numeric, p_online_price numeric, p_special_price numeric, p_wholesale_price numeric, p_recommended boolean, p_unit text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare result jsonb; v_id uuid;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 if p_unit is null or not public.rw_product_unit_allowed_v1(p_tenant,p_branch,p_unit) then raise exception 'RW_UNIT_UNKNOWN';end if;
 result:=public.rw_catalog_save_v1(p_tenant,p_branch,p_actor,p_product,p_expected_updated_at,p_sku,p_name,p_category,p_store_price,p_online_price,p_special_price,p_wholesale_price,p_recommended);
 v_id:=(result->>'id')::uuid;
 update public.products set sell_unit=p_unit,updated_at=now() where id=v_id and tenant_id=p_tenant and branch_id=p_branch;
 if not found then raise exception 'RW_INVALID_CATALOG';end if;
 return (select jsonb_build_object('id',id,'sku',sku,'updated_at',updated_at,'sell_unit',sell_unit) from public.products where id=v_id and tenant_id=p_tenant and branch_id=p_branch);
end $function$;
REVOKE ALL ON FUNCTION public.rw_catalog_save_with_unit_v1(uuid,uuid,uuid,uuid,timestamp with time zone,text,text,text,numeric,numeric,numeric,numeric,boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rw_catalog_save_with_unit_v1(uuid,uuid,uuid,uuid,timestamp with time zone,text,text,text,numeric,numeric,numeric,numeric,boolean,text) TO service_role;

CREATE OR REPLACE FUNCTION public.rw_live_branch_stock_adjust_v1(p_tenant uuid, p_branch uuid, p_product uuid, p_actor uuid, p_request uuid, p_approver uuid, p_kind text, p_delta integer, p_opening_unit_cost numeric, p_reason text, p_evidence text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement_id uuid:=gen_random_uuid();
 v_approval_id uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_command jsonb;
 v_result jsonb;
 v_next_qty numeric;
 v_next_cost numeric;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled) then
  raise exception 'RW_BRANCH_STOCK_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_kind is null or p_kind not in ('opening_balance','count_adjustment')
  or p_delta is null or p_delta=0 or abs(p_delta::bigint)>999999999
  or p_reason is null or length(btrim(p_reason)) not between 1 and 500
  or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then raise exception 'RW_INVALID_STOCK_ADJUSTMENT';end if;
 if p_kind='opening_balance' then
  if p_delta<=0 or p_opening_unit_cost is null or p_opening_unit_cost<=0 or p_opening_unit_cost>9999999999.99 or p_opening_unit_cost<>round(p_opening_unit_cost,2) then
   raise exception 'RW_INVALID_STOCK_ADJUSTMENT';
  end if;
 elsif p_opening_unit_cost is not null then raise exception 'RW_INVALID_STOCK_ADJUSTMENT';end if;
 v_command:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,'approver',p_approver,'kind',p_kind,'product',p_product,'delta',p_delta,'opening_unit_cost',p_opening_unit_cost,'reason',btrim(p_reason),'evidence',btrim(p_evidence));
 -- Reuse the tenant-wide append-only RW command ledger and its request lock.
 -- A generic sales-retention purge of stock_movements must not permit replay.
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_command
    or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 if exists(select 1 from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and request_id=v_request)
 then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
 perform 1 from public.products where id=p_product and tenant_id=p_tenant and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
  where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece' and i.name like 'STOCK:%'
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand<0 or v_ingredient.quantity_on_hand<>trunc(v_ingredient.quantity_on_hand)
  or v_ingredient.avg_unit_cost<0 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 v_next_qty:=v_ingredient.quantity_on_hand+p_delta;
 if v_next_qty<0 then raise exception 'RW_INSUFFICIENT_STOCK';end if;
 if v_next_qty>999999999 then raise exception 'RW_INVALID_STOCK_ADJUSTMENT';end if;
 if p_kind='opening_balance' then
  -- Only a zero, uncosted SKU without prior movements. Verified opening evidence is mandatory.
  if v_ingredient.quantity_on_hand<>0 or v_ingredient.avg_unit_cost<>0
    or exists(select 1 from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and ingredient_id=v_ingredient.id)
    or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
  then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
  v_next_cost:=p_opening_unit_cost;
 else
  -- Count corrections use the verified existing carrying cost; never invent cost.
  if v_ingredient.avg_unit_cost<=0 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
  v_next_cost:=v_ingredient.avg_unit_cost;
 end if;
 v_result:=jsonb_build_object('movement_id',v_movement_id,'product_id',p_product,
  'quantity_before',v_ingredient.quantity_on_hand,'quantity_after',v_next_qty,
  'unit_cost_before',v_ingredient.avg_unit_cost,'unit_cost_after',v_next_cost,
  'value_before',v_ingredient.quantity_on_hand*v_ingredient.avg_unit_cost,
  'value_after',v_next_qty*v_next_cost,'duplicate_request',false);
 -- Match the existing production trigger: approval target MUST be the exact movement ID.
 -- Approval, balance update, movement and consumption are one atomic transaction.
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval_id,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement_id,
  jsonb_build_object('command',v_command,'result',v_result)::text,clock_timestamp()+interval '5 minutes');
 update public.ingredients set quantity_on_hand=v_next_qty,avg_unit_cost=v_next_cost
  where id=v_ingredient.id and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement_id,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_delta,btrim(p_reason),'products',p_product,v_approval_id,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval_id;
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(p_tenant,p_request,p_actor,v_command,v_result);
 return v_result;
end $function$;
REVOKE ALL ON FUNCTION public.rw_live_branch_stock_adjust_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rw_live_branch_stock_adjust_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.rw_product_units_manage_v1(t uuid, b uuid, a uuid, op text, old_name text, new_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare defaults text[]:=array['ชิ้น','ลัง','กล่อง','แพ็ค','ถุง','ขวด','ชุด'];
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(t,b,a,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b and stage='readiness' and catalog_enabled) then raise exception 'RW_CATALOG_NOT_ENABLED';end if;
 if op not in ('list','create','rename','delete') or op is null then raise exception 'RW_INVALID_UNIT';end if;
 if op<>'list' then
  perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||t::text||':'||b::text,0));
  if op in ('create','rename') then
   if new_name is null or length(new_name) not between 1 and 40 or new_name<>btrim(new_name) or new_name ~ '[[:cntrl:]]' or new_name ~ '^[=+@-]' then raise exception 'RW_INVALID_UNIT';end if;
   if public.rw_product_unit_allowed_v1(t,b,new_name) then raise exception 'RW_UNIT_DUPLICATE';end if;
  end if;
  if op in ('rename','delete') then
   if old_name=any(defaults) then raise exception 'RW_UNIT_BUILTIN';end if;
   if not exists(select 1 from public.rw_product_units_v1 where tenant_id=t and branch_id=b and name=old_name) then raise exception 'RW_UNIT_UNKNOWN';end if;
   if exists(select 1 from public.products where tenant_id=t and branch_id=b and sell_unit=old_name) then raise exception 'RW_UNIT_IN_USE';end if;
  end if;
  if op='create' then
   if (select count(*) from public.rw_product_units_v1 where tenant_id=t and branch_id=b)>=100 then raise exception 'RW_INVALID_UNIT';end if;
   insert into public.rw_product_units_v1(tenant_id,branch_id,name,created_by) values(t,b,new_name,a);
  elsif op='rename' then update public.rw_product_units_v1 set name=new_name where tenant_id=t and branch_id=b and name=old_name;
  elsif op='delete' then delete from public.rw_product_units_v1 where tenant_id=t and branch_id=b and name=old_name;
  end if;
 end if;
 return to_jsonb(defaults||coalesce((select array_agg(name order by name) from public.rw_product_units_v1 where tenant_id=t and branch_id=b),array[]::text[]));
end $function$;
REVOKE ALL ON FUNCTION public.rw_product_units_manage_v1(uuid,uuid,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rw_product_units_manage_v1(uuid,uuid,uuid,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.rw_reference_cost_set_v1(p_tenant uuid, p_branch uuid, p_actor uuid, p_product uuid, p_request uuid, p_expected_updated_at timestamp with time zone, p_cost numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
end $function$;
REVOKE ALL ON FUNCTION public.rw_reference_cost_set_v1(uuid,uuid,uuid,uuid,uuid,timestamp with time zone,numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rw_reference_cost_set_v1(uuid,uuid,uuid,uuid,uuid,timestamp with time zone,numeric) TO service_role;

CREATE OR REPLACE FUNCTION app.enforce_approval_approver_role()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
begin
  if exists (
    select 1
    from user_branch_roles ubr
    where ubr.user_id = new.approved_by
      and ubr.tenant_id = new.tenant_id
      and ubr.branch_id = new.branch_id
      and ubr.role in ('manager', 'owner')
  ) then
    return new;
  end if;

  if new.action = 'cancel_bill' and exists (
    select 1
    from user_branch_roles ubr
    join pos_user_approval_permissions permission
      on permission.tenant_id = ubr.tenant_id
     and permission.branch_id = ubr.branch_id
     and permission.user_id = ubr.user_id
     and permission.action = 'cancel_bill'
     and permission.is_enabled = true
    where ubr.user_id = new.approved_by
      and ubr.tenant_id = new.tenant_id
      and ubr.branch_id = new.branch_id
      and ubr.role = 'staff'
  ) then
    return new;
  end if;

  raise exception 'Approver is not authorized for this action in the same branch.';
end;
$function$;
CREATE OR REPLACE FUNCTION app.enforce_stock_adjustment_approval()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
begin
  if new.movement_type = 'manual_adjustment' then
    if new.approval_id is null then
      raise exception 'Manual stock adjustment requires approval.';
    end if;

    if not exists (
      select 1
      from manager_pin_approvals a
      where a.id = new.approval_id
        and a.action = 'stock_adjustment'
        and a.target_table = 'stock_movements'
        and a.target_id = new.id
        and a.expires_at > now()
    ) then
      raise exception 'Stock adjustment approval is invalid or expired.';
    end if;
  end if;

  return new;
end;
$function$;
DROP TRIGGER IF EXISTS trg_stock_adjustment_guard ON public.stock_movements;
DROP TRIGGER IF EXISTS trg_manager_pin_approval_guard ON public.manager_pin_approvals;
CREATE TRIGGER trg_manager_pin_approval_guard BEFORE INSERT OR UPDATE ON public.manager_pin_approvals FOR EACH ROW EXECUTE FUNCTION app.enforce_approval_approver_role();
CREATE TRIGGER trg_stock_adjustment_guard BEFORE INSERT ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION app.enforce_stock_adjustment_approval();
