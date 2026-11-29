begin;
do $uat$
declare
 t uuid:='11111111-1111-4111-8111-111111111111'; b uuid:='22222222-2222-4222-8222-222222222222';
 p1 uuid:='d2000000-0000-4000-8000-000000000001'; p2 uuid:='d2000000-0000-4000-8000-000000000002'; r jsonb;
begin
 insert into public.products(id,tenant_id,branch_id,sku,name,category,price,sell_unit,metadata)
 values(p1,t,b,'UAT-RETIRE-1','Empty material','UAT',100,'kg','{"business_mode":"recycling"}'),
 (p2,t,b,'UAT-RETIRE-2','Stock material','UAT',100,'kg','{"business_mode":"recycling"}');
 insert into public.recycling_stock_balances(tenant_id,branch_id,product_id,quantity_base,carrying_cost_minor) values(t,b,p2,2,50000);
 begin
 perform public.recycling_retire_materials_guarded(t,b,array[p1,p2],false);
 raise exception 'UNSAFE_BULK_DELETE_ALLOWED';
 exception when others then if sqlerrm<>'recycling_material_has_stock' then raise; end if; end;
 if (select count(*) from public.products where id in(p1,p2) and is_active)<>2 then raise exception 'PARTIAL_UNCONFIRMED_DELETE'; end if;
 r:=public.recycling_retire_materials_guarded(t,b,array[p1,p2],true);
 if r->'deleted_ids'<>jsonb_build_array(p1) or r->'retained_ids'<>jsonb_build_array(p2) then raise exception 'BAD_RESULT %',r; end if;
 if not exists(select 1 from public.products where id=p1 and not is_active and deleted_at is not null) or not exists(select 1 from public.products where id=p2 and is_active and deleted_at is null) then raise exception 'BAD_RETIREMENT'; end if;
 if not exists(select 1 from public.recycling_stock_balances where product_id=p2 and quantity_base=2 and carrying_cost_minor=50000) then raise exception 'STOCK_CHANGED'; end if;
 if has_function_privilege('authenticated','public.recycling_retire_materials_guarded(uuid,uuid,uuid[],boolean)','execute') then raise exception 'RPC_EXPOSED'; end if;
end; $uat$;
rollback;
