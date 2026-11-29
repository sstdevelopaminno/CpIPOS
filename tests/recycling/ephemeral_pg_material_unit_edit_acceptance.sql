-- Synthetic material editing; never touches production.
begin;
do $uat$
declare
 t uuid:='11111111-1111-4111-8111-111111111111';
 b uuid:='22222222-2222-4222-8222-222222222222';
 p uuid:='d1000000-0000-4000-8000-000000000001';
 actor uuid:='33333333-3333-4333-8333-333333333333';
 r jsonb;
begin
 insert into public.products(id,tenant_id,branch_id,sku,name,category,price,sell_unit,metadata)
 values(p,t,b,'UAT-UNIT-EDIT','Synthetic material','UAT',100,'kg','{"business_mode":"recycling","recycling_price_basis":"kg","recycling_price_unit":"kg","recycling_buy_price":80}');
 r:=public.recycling_edit_material_guarded(t,b,p,'kg','UAT-UNIT-EDIT','Synthetic material','UAT',200,'piece','carton',150,null);
 if r->'metadata'->>'recycling_price_unit' <> 'carton' or r->>'sell_unit'<>'piece' then raise exception 'CHANGE_TO_CARTON_FAILED'; end if;
 if not exists(select 1 from public.products where tenant_id=t and branch_id=b and id=p and sell_unit='piece' and metadata->>'recycling_price_basis'='piece' and metadata->>'recycling_price_unit'='carton') then raise exception 'CARTON_READBACK_FAILED'; end if;
 perform public.recycling_set_price_unit_visibility(t,b,actor,'custom:แพ็ก',true);
 r:=public.recycling_edit_material_guarded(t,b,p,'carton','UAT-UNIT-EDIT','Synthetic material','UAT',300,'piece','custom:แพ็ก',250,null);
 if r->'metadata'->>'recycling_price_unit' <> 'custom:แพ็ก' then raise exception 'CHANGE_TO_CUSTOM_FAILED'; end if;
 if not exists(select 1 from public.products where tenant_id=t and branch_id=b and id=p and metadata->>'recycling_price_unit'='custom:แพ็ก') then raise exception 'CUSTOM_READBACK_FAILED'; end if;
 begin
  perform public.recycling_edit_material_guarded(t,b,p,'carton','UAT-UNIT-EDIT','Synthetic material','UAT',200,'piece','piece',150,null);
  raise exception 'STALE_EDIT_ACCEPTED';
 exception when others then if sqlerrm <> 'recycling_material_unit_changed' then raise; end if; end;
 insert into public.recycling_stock_balances(tenant_id,branch_id,product_id,quantity_base,carrying_cost_minor) values(t,b,p,2,50000);
 begin
  perform public.recycling_edit_material_guarded(t,b,p,'custom:แพ็ก','UAT-UNIT-EDIT','Synthetic material','UAT',100,'kg','kg',80,null);
  raise exception 'STOCK_UNIT_CHANGE_ACCEPTED';
 exception when others then if sqlerrm <> 'recycling_material_unit_history_locked' then raise; end if; end;
 r:=public.recycling_edit_material_guarded(t,b,p,'custom:แพ็ก','UAT-UNIT-EDIT','Synthetic material','UAT',350,'piece','custom:แพ็ก',250,null);
 if r->>'price'<>'350' then raise exception 'SAME_UNIT_PRICE_EDIT_FAILED'; end if;
 if not exists(select 1 from public.recycling_stock_balances where product_id=p and quantity_base=2 and carrying_cost_minor=50000) then raise exception 'BALANCE_CHANGED'; end if;
 if has_function_privilege('authenticated','public.recycling_edit_material_guarded(uuid,uuid,uuid,text,text,text,text,numeric,text,text,numeric,text)','execute') then raise exception 'RPC_EXPOSED'; end if;
 raise notice 'PASS: guarded unit selection, stale edits, stock protection, same-unit edit and permissions';
end;
$uat$;
rollback;
