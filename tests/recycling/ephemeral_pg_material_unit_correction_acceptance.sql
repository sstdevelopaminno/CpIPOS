-- Disposable database: exercise the production VAT-aware posting RPC, unit correction and guarded reversal.
begin;
do $uat$
declare
 t uuid:='11111111-1111-4111-8111-111111111111';
 b uuid:='22222222-2222-4222-8222-222222222222';
 cashier uuid:='33333333-3333-4333-8333-333333333333';
 actor uuid:='44444444-4444-4444-8444-444444444444';
 p uuid:='d3000000-0000-4000-8000-000000000001';
 sh uuid:='d3000000-0000-4000-8000-000000000002';
 old_tx uuid; new_tx uuid; rev timestamptz; r jsonb;
begin
 insert into public.products(id,tenant_id,branch_id,sku,name,category,price,sell_unit,metadata)
 values(p,t,b,'UAT-CORRECT-UNIT','Synthetic carton','UAT',18,'kg','{"business_mode":"recycling","recycling_price_basis":"kg","recycling_price_unit":"kg","recycling_buy_price":15}');
 insert into public.shifts(id,tenant_id,branch_id,opening_cash,status) values(sh,t,b,200,'open');
 r:=public.recycling_post_transaction_vat(t,b,sh,cashier,'d3000000-0000-4000-8000-000000000003','buy','credit','Synthetic supplier',
 jsonb_build_array(jsonb_build_object('product_id',p,'quantity',3,'unit','kg','expected_price',15)));
 old_tx:=(r->>'id')::uuid;
 select updated_at into rev from public.recycling_stock_balances where product_id=p;
 begin
 perform public.recycling_correct_material_unit_guarded(t,b,p,'kg','UAT-CORRECT-UNIT','Synthetic carton','UAT',18,'piece','carton',15,null,actor,2,rev,3,'Wrong original unit confirmed');
 raise exception 'STALE_CORRECTION_ACCEPTED';
 exception when others then if sqlerrm<>'recycling_unit_correction_stale_stock' then raise; end if; end;
 begin
 perform public.recycling_correct_material_unit_guarded(t,b,p,'kg','UAT-CORRECT-UNIT','Synthetic carton','UAT',18,'piece','carton',15,null,actor,3,rev,0,'Wrong original unit confirmed');
 raise exception 'ZERO_CORRECTION_ACCEPTED';
 exception when others then if sqlerrm<>'recycling_unit_correction_requires_adjustment' then raise; end if; end;
 r:=public.recycling_correct_material_unit_guarded(t,b,p,'kg','UAT-CORRECT-UNIT','Synthetic carton','UAT',18,'piece','carton',15,null,actor,3,rev,3,'Wrong original unit confirmed');
 if r->'metadata'->>'recycling_price_unit'<>'carton' or r->>'id'<>p::text then raise exception 'UNIT_NOT_SAVED'; end if;
 if not exists(select 1 from public.recycling_stock_balances where product_id=p and quantity_base=3 and carrying_cost_minor=4500 and last_transaction_id is null) then raise exception 'BALANCE_CHANGED'; end if;
 if not exists(select 1 from public.recycling_material_unit_corrections where product_id=p and old_unit='kg' and new_unit='carton' and old_quantity=3 and new_quantity=3 and carrying_cost_minor=4500 and previous_transaction_id=old_tx and actor_id=actor) then raise exception 'MISSING_AUDIT'; end if;
 if not exists(select 1 from public.recycling_transaction_lines where transaction_id=old_tx and product_id=p and original_unit='kg' and base_quantity=3) then raise exception 'HISTORY_CHANGED'; end if;
 begin
 perform public.recycling_void_unposted_transaction(t,b,old_tx,actor,'d3000000-0000-4000-8000-000000000004','Attempt old unit reversal',true,false);
 raise exception 'OLD_VOID_ACCEPTED';
 exception when others then if sqlerrm<>'recycling_void_material_has_later_movement' then raise; end if; end;
 r:=public.recycling_post_transaction_vat(t,b,sh,cashier,'d3000000-0000-4000-8000-000000000005','sell','credit','Synthetic buyer',
 jsonb_build_array(jsonb_build_object('product_id',p,'quantity',1,'unit','carton','expected_price',18)));
 new_tx:=(r->>'id')::uuid;
 if not exists(select 1 from public.recycling_stock_balances where product_id=p and quantity_base=2 and carrying_cost_minor=3000 and last_transaction_id=new_tx) then raise exception 'NEW_UNIT_SALE_FAILED'; end if;
 perform public.recycling_void_unposted_transaction(t,b,new_tx,actor,'d3000000-0000-4000-8000-000000000006','Approved new unit reversal',true,false);
 if not exists(select 1 from public.recycling_stock_balances where product_id=p and quantity_base=3 and carrying_cost_minor=4500 and last_transaction_id is null) then raise exception 'NEW_UNIT_VOID_FAILED'; end if;
 if has_function_privilege('authenticated','public.recycling_correct_material_unit_guarded(uuid,uuid,uuid,text,text,text,text,numeric,text,text,numeric,text,uuid,numeric,timestamptz,numeric,text)','execute') or has_table_privilege('authenticated','public.recycling_material_unit_corrections','select') then raise exception 'CORRECTION_EXPOSED'; end if;
end; $uat$;
rollback;
