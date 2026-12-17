\set ON_ERROR_STOP on
begin;
do $$begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
alter table public.products add column category text not null default 'synthetic',add column name text not null default 'synthetic',add column price numeric not null default 0,add column sell_unit text not null default 'unit',add column metadata jsonb not null default '{}'::jsonb,add column updated_at timestamptz not null default now();
alter table public.products add unique(tenant_id,branch_id,sku);
alter table public.ingredients add column reorder_level numeric not null default 0,add unique(tenant_id,branch_id,name);
create table public.product_categories(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,name text not null,created_by uuid,unique(tenant_id,branch_id,name));
grant select,insert on public.product_categories,public.recipes to service_role;
grant insert on public.products,public.ingredients to service_role;
\ir ../rw-catalog-save-candidate.sql
\ir ../rw-bulk-catalog-save-candidate.sql
\ir ../../../supabase/migrations/20261201035250_rw_live_branch_stock_adjust_v1_default_off.sql
grant insert on public.rw_warehouse_commands to service_role;
\ir ../rw-multi-tier-pricing-candidate.sql
do $$begin if has_function_privilege('authenticated','public.rw_catalog_save_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean)','EXECUTE') or has_function_privilege('anon','public.rw_catalog_save_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean)','EXECUTE') then raise exception 'RW_CATALOG_PUBLIC_GRANT';end if;end$$;
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','synthetic catalog gate');
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; result jsonb;
begin
 begin perform public.rw_catalog_save_v1(t,b,a,null,null,'000123','RW sample','Catalog',10,11,null,8,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CATALOG_NOT_ENABLED' then raise;end if;end;
end $test$;
reset role;
update public.rw_live_branch_release set catalog_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; other_t uuid:='00000000-0000-0000-0000-000000000002'; other_b uuid:='00000000-0000-0000-0000-000000000012'; result jsonb; p uuid; i uuid; rev timestamptz;
begin
 result:=public.rw_catalog_save_v1(t,b,a,null,null,'000123','RW sample','Catalog',10,11,9,8,true);
 p:=(result->>'id')::uuid;rev:=(result->>'updated_at')::timestamptz;
 select ingredient_id into i from public.recipes where product_id=p and quantity_per_item=1 and not applies_when_takeaway_only;
 if i is null or (select count(*) from public.recipes where product_id=p)<>1 or not exists(select 1 from public.ingredients where id=i and base_unit='piece' and name like 'STOCK:%' and quantity_on_hand=0 and avg_unit_cost=0) then raise exception 'RW_CATALOG_MAPPING';end if;
 if not exists(select 1 from public.products where id=p and sku='000123' and price=10 and stock_deduction_mode='recipe_deduction' and metadata->>'rw_online_price'='11' and metadata->>'rw_wholesale_price'='8' and metadata->>'special_price'='9') then raise exception 'RW_CATALOG_PRICES';end if;
 begin perform public.rw_catalog_save_v1(t,b,a,null,null,'000123','Other name','Catalog',10,null,null,null,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_DUPLICATE_SKU' then raise;end if;end;
 begin perform public.rw_catalog_save_v1(t,b,a,null,null,'ANOTHER','RW sample','Catalog',10,null,null,null,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_DUPLICATE_NAME' then raise;end if;end;
 begin perform public.rw_catalog_save_v1(other_t,other_b,a,null,null,'CROSS','Cross','Catalog',10,null,null,null,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 -- Simulate a verified external receipt within rollback fixture only.
 update public.ingredients set quantity_on_hand=7,avg_unit_cost=3 where id=i;
 perform public.rw_catalog_save_v1(t,b,a,p,rev,'000123','RW renamed','Catalog',12,null,null,10,false);
 if not exists(select 1 from public.ingredients where id=i and quantity_on_hand=7 and avg_unit_cost=3) or (select count(*) from public.recipes where product_id=p and ingredient_id=i)<>1 then raise exception 'RW_EDIT_CHANGED_STOCK';end if;
 if not exists(select 1 from public.products where id=p and name='RW renamed' and price=12 and not (metadata ? 'special_price') and metadata->>'rw_wholesale_price'='10') then raise exception 'RW_EDIT_METADATA';end if;
 begin perform public.rw_catalog_save_v1(t,b,a,p,rev-interval '1 second','000123','Stale','Catalog',99,null,null,null,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CATALOG_CONFLICT' then raise;end if;end;
 if exists(select 1 from public.stock_movements where ingredient_id=i) then raise exception 'RW_CATALOG_POSTED_STOCK';end if;
end $test$;
reset role;
do $$begin
 if has_function_privilege('authenticated','public.rw_bulk_catalog_save_v1(uuid,uuid,uuid,jsonb)','EXECUTE') or has_function_privilege('anon','public.rw_bulk_catalog_save_v1(uuid,uuid,uuid,jsonb)','EXECUTE') then raise exception 'RW_BULK_PUBLIC_GRANT';end if;
end$$;
set local role service_role;
do $bulk_test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; x jsonb; y jsonb; result jsonb; detail text;
begin
 x:='{"sku":"000987","name":"Bulk A","category":"Bulk Cat","storePrice":10,"onlinePrice":null,"specialPrice":null,"wholesalePrice":8,"recommended":false}';
 y:='{"sku":"000988","name":"Bulk B","category":"Bulk Cat","storePrice":20,"onlinePrice":22,"specialPrice":19,"wholesalePrice":15,"recommended":true}';
 begin
  perform public.rw_bulk_catalog_save_v1(t,b,a,jsonb_build_array(x,x));
  raise exception 'EXPECTED_FAILURE';
 exception when others then
  get stacked diagnostics detail=pg_exception_detail;
  if sqlerrm<>'RW_DUPLICATE_SKU' or detail<>'2' then raise;end if;
 end;
 if exists(select 1 from public.products where tenant_id=t and branch_id=b and sku='000987') or exists(select 1 from public.product_categories where tenant_id=t and branch_id=b and name='Bulk Cat') then raise exception 'RW_BULK_PARTIAL_WRITE';end if;
 result:=public.rw_bulk_catalog_save_v1(t,b,a,jsonb_build_array(x,y));
 if jsonb_array_length(result)<>2 or result->0->>'sku'<>'000987' or result->1->>'sku'<>'000988' then raise exception 'RW_BULK_RESULT';end if;
 if (select count(*) from public.products p join public.recipes r on r.product_id=p.id join public.ingredients i on i.id=r.ingredient_id where p.tenant_id=t and p.branch_id=b and p.sku in ('000987','000988') and r.quantity_per_item=1 and i.quantity_on_hand=0 and i.avg_unit_cost=0)<>2 then raise exception 'RW_BULK_MAPPING';end if;
 if exists(select 1 from public.stock_movements m join public.recipes r on r.ingredient_id=m.ingredient_id join public.products p on p.id=r.product_id where p.tenant_id=t and p.branch_id=b and p.sku in ('000987','000988')) then raise exception 'RW_BULK_POSTED_STOCK';end if;
 begin perform public.rw_bulk_catalog_save_v1('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012',a,jsonb_build_array(x));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_bulk_catalog_save_v1(t,b,a,'[]');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_CATALOG' then raise;end if;end;
end $bulk_test$;
reset role;
do $$begin
 if has_function_privilege('anon','public.rw_catalog_price_tiers_save_candidate(uuid,uuid,uuid,uuid,timestamptz,bigint,bigint,jsonb)','execute') or has_function_privilege('authenticated','public.rw_catalog_price_tiers_save_candidate(uuid,uuid,uuid,uuid,timestamptz,bigint,bigint,jsonb)','execute') then raise exception 'RW_TIER_ACL';end if;
end$$;
set local role service_role;
do $tier_test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';p uuid;rev timestamptz;nextrev timestamptz;result jsonb;m jsonb;ingredient uuid;
 tiers jsonb:='[{"minBaseUnits":48,"unitPriceSatang":2050},{"minBaseUnits":6,"unitPriceSatang":2300},{"minBaseUnits":24,"unitPriceSatang":2200}]';
 normalized jsonb:='[{"minBaseUnits":6,"unitPriceSatang":2300},{"minBaseUnits":24,"unitPriceSatang":2200},{"minBaseUnits":48,"unitPriceSatang":2050}]';
begin
 result:=public.rw_catalog_save_v1(t,b,a,null,null,'000456','Tier sample','Catalog',25,29,24,23,false);
 p:=(result->>'id')::uuid;rev:=(result->>'updated_at')::timestamptz;
 select ingredient_id into strict ingredient from public.recipes where product_id=p;
 result:=public.rw_catalog_price_tiers_save_candidate(t,b,a,p,rev,6,24,tiers);
 nextrev:=(result->>'revision')::timestamptz;
 select metadata into strict m from public.products where id=p and tenant_id=t and branch_id=b and updated_at=nextrev and sku='000456' and price=25;
 if nextrev<=rev or not(m @> jsonb_build_object('rw_price_tiers_v1',normalized,'rw_pack_pieces',6,'rw_carton_pieces',24,'rw_wholesale_price',23,'rw_wholesale_min_pieces',6,'rw_online_price',29,'special_price',24)) then raise exception 'RW_TIER_PERSISTENCE';end if;
 if public.rw_quote_price_tiers_candidate(2500,m,'piece',5,'wholesale')<> '{"baseQuantity":5,"unitPriceSatang":2500,"lineTotalSatang":12500,"appliedTier":null}'::jsonb
 or public.rw_quote_price_tiers_candidate(2500,m,'pack',1,'wholesale')<> '{"baseQuantity":6,"unitPriceSatang":2300,"lineTotalSatang":13800,"appliedTier":6}'::jsonb
 or public.rw_quote_price_tiers_candidate(2500,m,'carton',1,'wholesale')<> '{"baseQuantity":24,"unitPriceSatang":2200,"lineTotalSatang":52800,"appliedTier":24}'::jsonb
 or public.rw_quote_price_tiers_candidate(2500,m,'carton',2,'wholesale')<> '{"baseQuantity":48,"unitPriceSatang":2050,"lineTotalSatang":98400,"appliedTier":48}'::jsonb
 or public.rw_quote_price_tiers_candidate(2500,m,'carton',2,'retail')<> '{"baseQuantity":48,"unitPriceSatang":2500,"lineTotalSatang":120000,"appliedTier":null}'::jsonb then raise exception 'RW_TIER_QUOTE_PARITY';end if;
 begin perform public.rw_catalog_price_tiers_save_candidate(t,b,a,p,rev,6,24,tiers);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PRICE_CONFLICT' then raise;end if;end;
 begin perform public.rw_catalog_price_tiers_save_candidate(t,b,'00000000-0000-0000-0000-000000000032',p,nextrev,6,24,tiers);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_catalog_price_tiers_save_candidate('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012',a,p,nextrev,6,24,tiers);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_catalog_price_tiers_save_candidate(t,b,a,p,nextrev,0,24,tiers);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_TIERS' then raise;end if;end;
 begin perform public.rw_catalog_price_tiers_save_candidate(t,b,a,p,nextrev,6,24,'[{"minBaseUnits":6,"unitPriceSatang":2300},{"minBaseUnits":6,"unitPriceSatang":2200}]');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_TIERS' then raise;end if;end;
 begin perform public.rw_catalog_save_v1(t,b,a,p,nextrev,'000456','Tier sample','Catalog',25,null,null,1,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CATALOG_CONFLICT' then raise;end if;end;
 if not exists(select 1 from public.products where id=p and updated_at=nextrev and metadata=m) or not exists(select 1 from public.ingredients where id=ingredient and quantity_on_hand=0 and avg_unit_cost=0) or exists(select 1 from public.stock_movements where ingredient_id=ingredient) then raise exception 'RW_TIER_SIDE_EFFECT';end if;
 result:=public.rw_catalog_price_tiers_save_candidate(t,b,a,p,nextrev,null,null,'[]');
 if not exists(select 1 from public.products where id=p and metadata @> '{"rw_price_tiers_v1":[],"rw_wholesale_price":null,"rw_wholesale_min_pieces":null,"rw_pack_pieces":null,"rw_carton_pieces":null}') then raise exception 'RW_TIER_CLEAR';end if;
end $tier_test$;
reset role;
\ir ../release/rw-catalog-batch-registry.sql
\ir ../rw-product-units-candidate.sql

do $batch_acl$begin
 if has_table_privilege('authenticated','public.rw_catalog_batches_v1','SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('anon','public.rw_catalog_batches_v1','SELECT,INSERT,UPDATE,DELETE') or has_function_privilege('authenticated','public.rw_catalog_batch_import_v1(uuid,uuid,uuid,text,jsonb)','EXECUTE') or has_function_privilege('anon','public.rw_catalog_batch_lookup_v1(uuid,uuid,uuid,text)','EXECUTE') then raise exception 'RW_BATCH_ACL';end if;
end$batch_acl$;
set local role service_role;
do $batch$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';r uuid:=gen_random_uuid();n text;v jsonb;z jsonb;ids uuid[];x jsonb:='{"sku":"BATCH-0001","name":"Batch sample","category":"Batch Cat","storePrice":10,"onlinePrice":null,"specialPrice":null,"wholesalePrice":8,"recommended":false}';
begin
 v:=public.rw_catalog_batch_issue_v1(t,b,a,r,'template','{}');n:=v->>'batchNo';
 if n !~ '^RWB-[0-9]{12}$' or v is distinct from public.rw_catalog_batch_issue_v1(t,b,a,r,'template','{}') then raise exception 'RW_BATCH_ISSUE_REPLAY';end if;
 begin perform public.rw_catalog_batch_import_v1(t,b,a,n,jsonb_build_array(x,x));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_DUPLICATE_SKU' then raise;end if;end;
 if exists(select 1 from public.products where tenant_id=t and branch_id=b and sku='BATCH-0001') or jsonb_array_length(public.rw_catalog_batch_lookup_v1(t,b,a,n)->'productIds')<>0 then raise exception 'RW_BATCH_PARTIAL';end if;
 v:=public.rw_catalog_batch_import_v1(t,b,a,n,jsonb_build_array(x));
 if v is distinct from public.rw_catalog_batch_import_v1(t,b,a,n,jsonb_build_array(x)) then raise exception 'RW_BATCH_IMPORT_REPLAY';end if;
 z:=public.rw_catalog_batch_lookup_v1(t,b,a,n);
 if z->'productIds' is distinct from jsonb_build_array(v->'products'->0->>'id') or z->>'importedAt' is null then raise exception 'RW_BATCH_LOOKUP';end if;
 begin perform public.rw_catalog_batch_import_v1(t,b,a,n,jsonb_build_array(x||'{"storePrice":20}'));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_BATCH_CONFLICT' then raise;end if;end;
 begin perform public.rw_catalog_batch_lookup_v1('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012',a,n);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 ids:=array[(v->'products'->0->>'id')::uuid];
 z:=public.rw_catalog_batch_issue_v1(t,b,a,gen_random_uuid(),'report',ids);
 if z->>'batchNo'=n or public.rw_catalog_batch_lookup_v1(t,b,a,z->>'batchNo')->'productIds' is distinct from to_jsonb(ids) then raise exception 'RW_BATCH_REPORT';end if;
 begin perform public.rw_catalog_batch_import_v1(t,b,a,z->>'batchNo',jsonb_build_array(x));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_BATCH_SCOPE' then raise;end if;end;
 raise notice 'RW_BATCH_ATOMIC_IMPORT_REPORT_REPLAY_SCOPE_PASS';
end $batch$;
reset role;
do $unit_acl$begin
 if has_table_privilege('anon','public.rw_product_units_v1','SELECT') or has_table_privilege('authenticated','public.rw_product_units_v1','INSERT') or has_function_privilege('authenticated','public.rw_catalog_batch_import_opening_v1(uuid,uuid,uuid,text,jsonb)','EXECUTE') or has_function_privilege('anon','public.rw_product_units_manage_v1(uuid,uuid,uuid,text,text,text)','EXECUTE') then raise exception 'RW_UNIT_ACL';end if;
end $unit_acl$;
update public.rw_live_branch_release set branch_stock_adjustment_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $unit$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';staff uuid:='00000000-0000-0000-0000-000000000032';n text;v jsonb;p uuid;m uuid;x jsonb:='{"sku":"UNIT-CSV-1","name":"Unit CSV one","category":"Units","storePrice":100,"onlinePrice":null,"specialPrice":null,"wholesalePrice":null,"recommended":false,"sellUnit":"โหล","openingQuantity":12,"openingUnitCost":35}';y jsonb;
begin
 perform public.rw_product_units_manage_v1(t,b,a,'create',null,'มัด');
 perform public.rw_product_units_manage_v1(t,b,a,'rename','มัด','โหล');
 begin perform public.rw_product_units_manage_v1(t,b,staff,'create',null,'Forbidden');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_product_units_manage_v1('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012',a,'list',null,null);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 n:=public.rw_catalog_batch_issue_v1(t,b,a,gen_random_uuid(),'template','{}')->>'batchNo';
 y:=x||'{"sku":"UNIT-CSV-2","name":"Unit CSV two","sellUnit":"missing"}';
 begin perform public.rw_catalog_batch_import_opening_v1(t,b,a,n,jsonb_build_array(x,y));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_UNIT_UNKNOWN' then raise;end if;end;
 if exists(select 1 from public.products where sku in ('UNIT-CSV-1','UNIT-CSV-2')) then raise exception 'RW_OPENING_PARTIAL';end if;
 v:=public.rw_catalog_batch_import_opening_v1(t,b,a,n,jsonb_build_array(x));
 p:=(v->'products'->0->>'id')::uuid;m:=(v->'products'->0->'openingMovement'->>'movement_id')::uuid;
 if not exists(select 1 from public.products p0 join public.recipes r on r.product_id=p0.id join public.ingredients i on i.id=r.ingredient_id where p0.id=p and p0.sell_unit='โหล' and i.quantity_on_hand=12 and i.avg_unit_cost=35) or not exists(select 1 from public.stock_movements where id=m and ref_id=p and quantity_delta=12) then raise exception 'RW_OPENING_INTEGRITY';end if;
 if v is distinct from public.rw_catalog_batch_import_opening_v1(t,b,a,n,jsonb_build_array(x)) or (select count(*) from public.stock_movements where ref_id=p)<>1 then raise exception 'RW_OPENING_REPLAY';end if;
 begin perform public.rw_catalog_batch_import_opening_v1(t,b,a,n,jsonb_build_array(x||'{"openingQuantity":13}'));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_BATCH_CONFLICT' then raise;end if;end;
 begin perform public.rw_product_units_manage_v1(t,b,a,'delete','โหล',null);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_UNIT_IN_USE' then raise;end if;end;
 perform public.rw_product_units_manage_v1(t,b,a,'create',null,'unused');
 perform public.rw_product_units_manage_v1(t,b,a,'delete','unused',null);
 raise notice 'RW_UNIT_OPENING_ATOMIC_REPLAY_ACL_PASS';
end $unit$;
reset role;
\ir ../rw-catalog-master-append-candidate.sql
do $master_acl$begin
 if has_table_privilege('authenticated','public.rw_catalog_master_appends_v1','SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('anon','public.rw_catalog_master_appends_v1','SELECT') or has_function_privilege('authenticated','public.rw_catalog_master_append_v1(uuid,uuid,uuid,text,uuid,jsonb)','EXECUTE') then raise exception 'RW_MASTER_ACL';end if;
end $master_acl$;
set local role service_role;
do $master$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';n text;r uuid;v jsonb;rows jsonb;prev jsonb;j integer; x jsonb:='{"sku":"MASTER-LEGACY","name":"Master legacy","category":"Master batch fixture","storePrice":10,"onlinePrice":null,"specialPrice":null,"wholesalePrice":null,"recommended":false}';
begin
 n:=public.rw_catalog_batch_issue_v1(t,b,a,gen_random_uuid(),'template','{}')->>'batchNo';
 perform public.rw_catalog_batch_import_v1(t,b,a,n,jsonb_build_array(x));
 r:=gen_random_uuid();
 v:=public.rw_catalog_master_append_v1(t,b,a,n,r,jsonb_build_array(x||'{"sku":"MASTER-OPEN","name":"Master opening","sellUnit":"ชิ้น","openingQuantity":2,"openingUnitCost":3}'));
 if (v->>'firstNo')::integer<>2 or (v->>'lastNo')::integer<>2 then raise exception 'RW_MASTER_LEGACY_OFFSET';end if;
 if v is distinct from public.rw_catalog_master_append_v1(t,b,a,n,r,jsonb_build_array(x||'{"sku":"MASTER-OPEN","name":"Master opening","sellUnit":"ชิ้น","openingQuantity":2,"openingUnitCost":3}')) then raise exception 'RW_MASTER_OPENING_REPLAY';end if;
 if (select count(*) from public.stock_movements where ref_id=(v->'products'->0->>'id')::uuid)<>1 then raise exception 'RW_MASTER_OPENING_DUPLICATE';end if;
 begin perform public.rw_catalog_master_append_v1(t,b,a,n,r,jsonb_build_array(x));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_BATCH_CONFLICT' then raise;end if;end;
 n:=public.rw_catalog_batch_issue_v1(t,b,a,gen_random_uuid(),'template','{}')->>'batchNo';
 for j in 0..0 loop
  select jsonb_agg(x||jsonb_build_object('sku','MASTER-STRESS-'||g,'name','Master stress '||g) order by g) into rows from generate_series(j*50+1,(j+1)*50) g;
  r:=gen_random_uuid();
  v:=public.rw_catalog_master_append_v1(t,b,a,n,r,rows);
  if (v->>'firstNo')::integer<>j*50+1 or (v->>'lastNo')::integer<>(j+1)*50 or jsonb_array_length(v->'products')<>50 then raise exception 'RW_MASTER_SEQUENCE';end if;
  if j=0 then
   if v is distinct from public.rw_catalog_master_append_v1(t,b,a,n,r,rows) then raise exception 'RW_MASTER_REPLAY';end if;
   if (public.rw_catalog_master_lookup_v1(t,b,a,n)->>'totalRows')::integer<>(j+1)*50 then raise exception 'RW_MASTER_TOTAL';end if;
   raise notice 'RW_MASTER_ROWS_%_PASS',(j+1)*50;
  end if;
  if j=0 then
   begin perform public.rw_catalog_master_append_v1(t,b,a,n,gen_random_uuid(),jsonb_build_array(x||'{"sku":"MASTER-ROLLBACK","name":"Master rollback"}',rows->0));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_DUPLICATE_SKU' then raise;end if;end;
   if exists(select 1 from public.products where sku='MASTER-ROLLBACK') then raise exception 'RW_MASTER_PARTIAL';end if;
   begin perform public.rw_catalog_batch_import_v1(t,b,a,n,jsonb_build_array(x||'{"sku":"MASTER-FENCE","name":"Master fence"}'));raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_BATCH_CONFLICT' then raise;end if;end;
   if exists(select 1 from public.products where sku='MASTER-FENCE') then raise exception 'RW_MASTER_FENCE_PARTIAL';end if;
   begin perform public.rw_catalog_master_append_v1(t,b,'00000000-0000-0000-0000-000000000032',n,gen_random_uuid(),rows);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
  end if;
 end loop;
 if (select count(*) from public.products where tenant_id=t and branch_id=b and sku like 'MASTER-STRESS-%')<>50 then raise exception 'RW_MASTER_PRODUCT_COUNT';end if;
 raise notice 'RW_MASTER_50_PRODUCTS_ATOMIC_REPLAY_ACL_PASS';
end $master$;
reset role;
\ir rw-promotion-persistence-assertions.sql
\ir rw-quotation-sales-order-assertions.sql
-- SKU correction is exercised only in the disposable, rolled-back catalogue fixture.
create table if not exists public.audit_logs(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,actor_user_id uuid,actor_role text,action text,target_table text,target_id uuid,metadata jsonb,before_data jsonb,after_data jsonb);
create table if not exists public.order_items(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,order_id uuid not null,product_id uuid not null);
grant select,insert on public.audit_logs to service_role;
grant select on public.order_items to service_role;
create table if not exists public.desktop_sales_orders(id uuid primary key,tenant_id uuid not null,branch_id uuid not null);
grant select on public.desktop_sales_orders to service_role;
\ir ../../../supabase/migrations/20261210082336_rw_catalog_barcode_edit_v1.sql
\ir ../rw-catalog-barcode-edit-candidate.sql
do $barcode_acl$ begin
 if has_function_privilege('anon','public.rw_catalog_edit_barcode_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean,text)','EXECUTE') or has_function_privilege('authenticated','public.rw_catalog_edit_barcode_v1(uuid,uuid,uuid,uuid,timestamptz,text,text,text,numeric,numeric,numeric,numeric,boolean,text)','EXECUTE') then raise exception 'RW_BARCODE_PUBLIC_GRANT';end if;
end $barcode_acl$;
set local role service_role;
do $barcode$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';r jsonb;p uuid;i uuid;rev timestamptz;fresh timestamptz;
begin
 r:=public.rw_catalog_save_v1(t,b,a,null,null,'BARCODE-OLD','Barcode edit fixture','Catalog',10,null,null,8,false);
 p:=(r->>'id')::uuid;rev:=(r->>'updated_at')::timestamptz;
 select ingredient_id into strict i from public.recipes where product_id=p;
 update public.products set metadata=metadata||'{"catalog_count_source":{"counted_quantity":9,"unit":"ชิ้น"}}'::jsonb where id=p;
 select updated_at into rev from public.products where id=p;
 begin perform public.rw_catalog_edit_barcode_v1(t,b,a,p,rev,'000123','Barcode edit fixture','Catalog',10,null,null,8,false,null);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_DUPLICATE_SKU' then raise;end if;end;
 begin perform public.rw_catalog_edit_barcode_v1(t,b,a,p,rev-interval '1 second','0000001234567','Barcode edit fixture','Catalog',10,null,null,8,false,null);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CATALOG_CONFLICT' then raise;end if;end;
 begin perform public.rw_catalog_edit_barcode_v1(t,b,'00000000-0000-0000-0000-000000000032',p,rev,'0000001234567','Barcode edit fixture','Catalog',10,null,null,8,false,null);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 -- Existing ingredient balance and cost must survive a barcode correction.
 update public.ingredients set quantity_on_hand=6,avg_unit_cost=3 where id=i;
 r:=public.rw_catalog_edit_barcode_v1(t,b,a,p,rev,'0000001234567','Barcode edit fixture','Catalog',10,null,null,8,false,null);
 fresh:=(r->>'updated_at')::timestamptz;
 if r->>'id'<>p::text or r->>'sku'<>'0000001234567' or not exists(select 1 from public.products where id=p and sku='0000001234567' and metadata->'catalog_count_source'->>'counted_quantity'='9' and price=10 and sell_unit='ชิ้น') or not exists(select 1 from public.recipes where product_id=p and ingredient_id=i) or not exists(select 1 from public.ingredients where id=i and quantity_on_hand=6 and avg_unit_cost=3) or exists(select 1 from public.stock_movements where ingredient_id=i) or (select count(*) from public.audit_logs where target_id=p and action='rw_catalog_barcode_edit' and before_data->>'sku'='BARCODE-OLD' and after_data->>'sku'='0000001234567')<>1 then raise exception 'RW_BARCODE_IDENTITY';end if;
 insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,created_by) values(t,b,i,'purchase',1,'fixture history',a);
 r:=public.rw_catalog_edit_barcode_v1(t,b,a,p,fresh,'0000007654321','Barcode edit fixture','Catalog',10,null,null,8,false,null);
 if r->>'id'<>p::text or r->>'sku'<>'0000007654321' or not exists(select 1 from public.ingredients where id=i and quantity_on_hand=6 and avg_unit_cost=3) or not exists(select 1 from public.recipes where product_id=p and ingredient_id=i) or (select count(*) from public.stock_movements where ingredient_id=i)<>1 or (select count(*) from public.audit_logs where target_id=p and action='rw_catalog_barcode_edit')<>2 then raise exception 'RW_BARCODE_HISTORY_IDENTITY';end if;
end $barcode$;
reset role;
-- Synthetic historical orders must still block re-keying, with no side effects.
insert into public.order_items(id,tenant_id,branch_id,order_id,product_id)
 select gen_random_uuid(),tenant_id,branch_id,gen_random_uuid(),id from public.products where sku='0000007654321';
set local role service_role;
do $history$
declare p public.products%rowtype;a uuid:='00000000-0000-0000-0000-000000000031';
begin
 select * into strict p from public.products where sku='0000007654321';
 begin
  perform public.rw_catalog_edit_barcode_v1(p.tenant_id,p.branch_id,a,p.id,p.updated_at,'HISTORY-BLOCK','Barcode edit fixture','Catalog',10,null,null,8,false,null);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_BARCODE_HISTORY_REVIEW' then raise;end if;end;
 if not exists(select 1 from public.products where id=p.id and sku=p.sku and updated_at=p.updated_at) or (select count(*) from public.audit_logs where target_id=p.id and action='rw_catalog_barcode_edit')<>2 then raise exception 'RW_HISTORY_BLOCK_SIDE_EFFECT';end if;
end $history$;
reset role;
select 'RW BARCODE EDIT IDENTITY / AUDIT / LEADING ZERO / HISTORY GUARD PASSED (DISPOSABLE)';

rollback;
select 'RW CATALOG AND BULK ATOMIC MAPPING PASSED';
select 'RW MULTI-TIER PERSISTENCE / SCOPED REVISION / SQL QUOTE / STOCK INTEGRITY PASSED (DISPOSABLE)';
