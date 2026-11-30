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
rollback;
select 'RW CATALOG AND BULK ATOMIC MAPPING PASSED';
