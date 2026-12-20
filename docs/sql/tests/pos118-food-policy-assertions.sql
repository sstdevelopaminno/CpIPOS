-- Runs only in disposable fixture after the guarded proposal.
CREATE OR REPLACE FUNCTION app.test_food_order(t uuid,b uuid,dev text,chan text,kind text,trusted boolean default false) RETURNS uuid LANGUAGE plpgsql AS $$
declare o uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); z uuid:=gen_random_uuid(); sid uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid(); req text:=gen_random_uuid()::text; args jsonb;
begin
 insert into public.shifts values(s,t,b,dev);
 if trusted then
   insert into public.pos_sessions values(sid,t,b,actor,'03af6b52-18e3-4a55-a480-8d10ba51d354',dev,s,'active',now()+interval '1 hour');
   args:=jsonb_build_object('p_tenant_id',t,'p_branch_id',b,'p_shift_id',s,'p_created_by',actor,
     'p_order_type',kind,'p_channel',chan,'p_table_id',case when kind='dine_in' then gen_random_uuid() else null end,
     'p_app_total_amount',50,'p_items','[]'::jsonb,'p_request_id',req,
     'p_financial_snapshot',jsonb_build_object('tax_total',3.50,'grand_total',53.50,'tax_lines','[]'::jsonb,'member_code','fixture'));
   if kind='dine_in' then
     insert into public.dining_tables values((args->>'p_table_id')::uuid,t,b,'occupied');
     insert into public.table_bill_sessions(id,tenant_id,branch_id,table_id,status)
       values(gen_random_uuid(),t,b,(args->>'p_table_id')::uuid,'open');
   end if;
   select r.order_id into o from public.create_pos118_food_order_tx(sid,args) r;
   if (select total_amount from public.orders where id=o)<>53.50 or
      (select tax_total from public.orders where id=o)<>3.50 or
      (select metadata->>'member_code' from public.orders where id=o)<>'fixture' then
     raise exception 'POS118_CREATE_FINANCIAL_SNAPSHOT_DRIFT'; end if;
   if kind='dine_in' and not exists(select 1 from public.table_bill_sessions bs join public.dining_tables dt on dt.id=bs.table_id
      where bs.order_id=o and bs.status='ordering' and dt.status='ordering') then
     raise exception 'POS118_CREATE_TABLE_ATTACHMENT_DRIFT'; end if;
   if not exists(select 1 from public.pos118_food_order_origin x where x.order_id=o and x.session_id=sid) then raise exception 'trusted origin not captured'; end if;
   if not exists(select 1 from public.create_pos118_food_order_tx(sid,args) r where r.order_id=o and r.duplicate_request) then raise exception 'trusted idempotency not preserved'; end if;
   if not exists(select 1 from public.create_pos118_food_order_tx(sid,jsonb_set(args,'{p_financial_snapshot,grand_total}','99')) r where r.order_id=o and r.duplicate_request)
      or (select total_amount from public.orders where id=o)<>53.50 then raise exception 'POS118_DUPLICATE_SNAPSHOT_REWRITE'; end if;
   update public.pos_sessions set device_code='POS-119' where id=sid;
   begin
     perform * from public.create_pos118_food_order_tx(sid,args);
     raise exception 'foreign device session accepted';
   exception when insufficient_privilege then null; end;
   update public.pos_sessions set device_code=dev where id=sid;
   if exists(select 1 from app.pos118_food_tx_context) then raise exception 'transaction authority leaked'; end if;
 else
   insert into public.orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,status) values(o,t,b,s,'fixture',kind::public.order_type,chan,'queued');
 end if;
 insert into public.products values(p,t,b,'noodles','fixture');
 insert into public.kitchen_zones values(z,t,b,true);
 insert into public.kitchen_routing_rules(id,tenant_id,branch_id,zone_id,product_id,is_active,priority) values(gen_random_uuid(),t,b,z,p,true,1);
 insert into public.order_items values(gen_random_uuid(),t,b,o,p,1,null,'{}','fixture');
 return o;
end;
$$;
DO $$
declare
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449';
 b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 d uuid:='03af6b52-18e3-4a55-a480-8d10ba51d354';
 other_t uuid:=gen_random_uuid(); other_b uuid:=gen_random_uuid();
 old_order uuid; direct_order uuid; other_order uuid; take_order uuid; qr_order uuid; mode_order uuid; p uuid; good_ing uuid:=gen_random_uuid(); other_ing uuid:=gen_random_uuid();
begin
 if has_table_privilege('anon','public.pos118_custom_food_policy','SELECT') or has_table_privilege('authenticated','public.pos118_custom_food_policy','UPDATE') or has_table_privilege('service_role','public.pos118_custom_food_policy','UPDATE') then raise exception 'policy permission leak'; end if;
 if not has_table_privilege('service_role','public.pos118_custom_food_policy','SELECT') then raise exception 'policy read missing'; end if;
 -- Missing row = old behavior, not automatically activated.
 old_order:=app.test_food_order(t,b,'POS-118','storefront','dine_in');
 if (select count(*) from public.kitchen_tickets where order_id=old_order)<>1 then raise exception 'default-off legacy route'; end if;
 insert into public.pos118_custom_food_policy(tenant_id,branch_id,device_id) values(t,b,d);
 other_order:=app.test_food_order(t,b,'POS-118','storefront','dine_in');
 if (select count(*) from public.kitchen_tickets where order_id=other_order)<>1 then raise exception 'disabled policy legacy route'; end if;
 update public.pos118_custom_food_policy set enabled=true where tenant_id=t and branch_id=b and device_id=d;
 -- Exact POS-118 insert trigger, direct function, add item and cancellation trigger.
 direct_order:=app.test_food_order(t,b,'POS-118','storefront','dine_in',true);
 select product_id into p from public.order_items where order_id=direct_order limit 1;
 insert into public.order_items values(gen_random_uuid(),t,b,direct_order,p,2,'extra','{}','fixture');
 perform * from app.enqueue_kitchen_order(t,b,direct_order,'manual-add','add',null);
 update public.orders set status='cancelled' where id=direct_order;
 if exists(select 1 from public.kitchen_tickets where order_id=direct_order) then raise exception 'direct store kitchen leaked'; end if;
 take_order:=app.test_food_order(t,b,'POS-118','walk_home','takeaway',true);
 if exists(select 1 from public.kitchen_tickets where order_id=take_order) then raise exception 'takeaway kitchen leaked'; end if;
 -- A client borrowing POS-118's shift must retain legacy kitchen routing.
 other_order:=app.test_food_order(t,b,'POS-118','storefront','dine_in');
 if not exists(select 1 from public.kitchen_tickets where order_id=other_order) then raise exception 'borrowed shift suppressed kitchen'; end if;
 if exists(select 1 from public.pos118_food_order_origin where order_id=other_order) then raise exception 'borrowed shift gained proof'; end if;
 if has_function_privilege('authenticated','public.create_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.create_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
    or has_table_privilege('authenticated','public.pos118_food_order_origin','INSERT')
    or has_table_privilege('service_role','app.pos118_food_tx_context','INSERT')
    or has_table_privilege('authenticated','app.pos118_food_tx_context','INSERT')
    or not has_function_privilege('service_role','public.create_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
 then raise exception 'origin privilege leak'; end if;
 -- Legacy tickets (already routed before activation) still cancel.
 update public.orders set status='cancelled' where id=old_order;
 if not exists(select 1 from public.kitchen_tickets where order_id=old_order and event_type='cancel') then raise exception 'legacy cancel lost'; end if;
 other_order:=app.test_food_order(t,b,'POS-119','storefront','dine_in');
 if not exists(select 1 from public.kitchen_tickets where order_id=other_order) then raise exception 'other device affected'; end if;
 other_order:=app.test_food_order(t,other_b,'POS-118','storefront','dine_in');
 if not exists(select 1 from public.kitchen_tickets where order_id=other_order) then raise exception 'other branch affected'; end if;
 other_order:=app.test_food_order(other_t,b,'POS-118','storefront','dine_in');
 if not exists(select 1 from public.kitchen_tickets where order_id=other_order) then raise exception 'other tenant affected'; end if;
 qr_order:=app.test_food_order(t,b,'POS-118','table_qr','dine_in');
 if not exists(select 1 from public.kitchen_tickets where order_id=qr_order) then raise exception 'QR path changed'; end if;
 mode_order:=app.test_food_order(t,b,'POS-118','storefront','delivery_manual');
 if not exists(select 1 from public.kitchen_tickets where order_id=mode_order) then raise exception 'other mode affected'; end if;
 -- Pricing table is not exposed to ordinary browser sessions.
 if has_table_privilege('authenticated','public.pos118_custom_ingredient_prices','UPDATE') or
    has_table_privilege('authenticated','public.pos118_custom_ingredient_prices','INSERT') or
    has_table_privilege('anon','public.pos118_custom_ingredient_prices','SELECT') then raise exception 'ingredient price browser privilege leak'; end if;
 if not has_table_privilege('service_role','public.pos118_custom_ingredient_prices','UPDATE') then raise exception 'price editor service privilege missing'; end if;
 insert into public.ingredients values(good_ing,t,b),(other_ing,other_t,b);
 insert into public.pos118_custom_ingredient_prices values(t,b,good_ing,500);
 begin
   insert into public.pos118_custom_ingredient_prices values(other_t,b,other_ing,500);
   raise exception 'other tenant ingredient price not rejected';
 exception when check_violation then null; end;
 begin
   insert into public.pos118_custom_ingredient_prices values(t,b,other_ing,500);
   raise exception 'mismatched ingredient ownership not rejected';
 exception when check_violation then null; end;
 begin
   update public.pos118_custom_ingredient_prices set price_satang=-1 where ingredient_id=good_ing;
   raise exception 'negative ingredient price not rejected';
 exception when check_violation then null; end;
 delete from public.ingredients where id=good_ing;
 if exists(select 1 from public.pos118_custom_ingredient_prices where ingredient_id=good_ing) then raise exception 'ingredient price orphan'; end if;
 begin
   insert into public.pos118_custom_food_policy values(t,other_b,d,true);
   raise exception 'other branch policy not rejected';
 exception when check_violation then null; end;
 raise notice 'POS118 scoped policy, default-off, trigger insertion/add/cancel, legacy and other-scope, RLS privileges and surcharge constraints PASS';
end;
$$;

-- Exercise the actual restricted service-role write/read, not just postgres owner.
insert into public.ingredients values('60000000-0000-4000-8000-000000000001','81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b');
set role service_role;
insert into public.pos118_custom_ingredient_prices values('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','60000000-0000-4000-8000-000000000001',500);
update public.pos118_custom_ingredient_prices set price_satang=700 where ingredient_id='60000000-0000-4000-8000-000000000001';
select price_satang from public.pos118_custom_ingredient_prices where ingredient_id='60000000-0000-4000-8000-000000000001';
reset role;
DO $$ BEGIN
 IF (select price_satang from public.pos118_custom_ingredient_prices where ingredient_id='60000000-0000-4000-8000-000000000001')<>700 THEN raise exception 'service role edit failed'; END IF;
END; $$;

-- Exercise the real guarded production catalog trigger (not just quote arithmetic)
-- across initial insert, replacement, notes-only mutation, rejection and cancellation.
DO $$
declare
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449';
 b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 d uuid:='03af6b52-18e3-4a55-a480-8d10ba51d354';
 o uuid; p uuid; line uuid:=gen_random_uuid(); special_line uuid:=gen_random_uuid();
 i uuid:=gen_random_uuid(); j uuid:=gen_random_uuid(); missing uuid:=gen_random_uuid();
 qr uuid; other uuid; legacy uuid; bad uuid:=gen_random_uuid();
begin
 update public.pos118_custom_food_policy set enabled=true where tenant_id=t and branch_id=b and device_id=d;
 o:=app.test_food_order(t,b,'POS-118','storefront','dine_in',true);
 select product_id into p from public.order_items where order_id=o limit 1;
 insert into public.ingredients(id,tenant_id,branch_id,name) values(i,t,b,'เส้นเล็ก'),(j,t,b,'เส้นใหญ่'),(missing,t,b,'บะหมี่');
 insert into public.recipes values(t,b,p,i),(t,b,p,j),(t,b,p,missing);
 insert into public.pos118_custom_ingredient_prices values(t,b,i,500),(t,b,j,700);
 insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,notes,metadata,name,unit_price)
 values(line,t,b,o,p,2,'เส้นเล็ก x2','{}','fixture',55);
 if (select line_total from public.order_items where id=line)<>110 then raise exception 'regular surcharge total mismatch'; end if;
 insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,notes,metadata,name,unit_price)
 values(special_line,t,b,o,p,1,'เส้นเล็ก, เส้นใหญ่','{}','fixture',67);
 if (select line_total from public.order_items where id=special_line)<>67 then raise exception 'special surcharge total mismatch'; end if;
 update public.order_items set notes='เส้นใหญ่ x2',unit_price=57 where id=line;
 if (select line_total from public.order_items where id=line)<>114 then raise exception 'replacement surcharge total mismatch'; end if;
 -- Free text is independent from options (including comma).
 update public.order_items set notes=E'เส้นใหญ่ x2\n[[CPIPOS_ITEM_DETAIL]]:detail,%20text' where id=line;
 begin
   update public.order_items set notes='เส้นใหญ่ x3' where id=line;
   raise exception 'notes-only stale price accepted';
 exception when others then if sqlerrm not like 'UNTRUSTED_POS118_INGREDIENT_PRICE:%' then raise; end if; end;
 begin
   update public.order_items set metadata='{"native_selection":{"price_kind":"regular"}}' where id=line;
   raise exception 'native marker bypass accepted';
 exception when others then if sqlerrm not like 'UNTRUSTED_POS118_INGREDIENT_PRICE:%' and sqlerrm<>'POS118_SELECTION_INVALID' then raise; end if; end;
 begin
   insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,notes,metadata,name,unit_price)
   values(bad,t,b,o,p,1,'บะหมี่ x2','{}','fixture',50);
   raise exception 'missing rate accepted';
 exception when others then if sqlerrm<>'POS118_INGREDIENT_RATE_MISSING' then raise; end if; end;
 begin
   insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,notes,metadata,name,unit_price)
   values(bad,t,b,o,p,1,'เส้นเล็ก x2','{}','fixture',50);
   raise exception 'forged base price accepted';
 exception when others then if sqlerrm not like 'UNTRUSTED_POS118_INGREDIENT_PRICE:%' then raise; end if; end;
 begin
   insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,notes,metadata,name,unit_price)
   values(bad,t,b,o,p,1,'เส้นเล็ก, เส้นเล็ก','{}','fixture',55);
   raise exception 'duplicate option accepted';
 exception when others then if sqlerrm<>'POS118_SELECTION_INVALID' then raise; end if; end;
 -- Cancellation preserves the prior price but zeroes the line.
 update public.order_items set quantity=0,metadata='{"bill_line_state":"cancelled"}' where id=line;
 if (select line_total from public.order_items where id=line)<>0 then raise exception 'cancellation total mismatch'; end if;
 qr:=app.test_food_order(t,b,'POS-118','table_qr','dine_in');
 other:=app.test_food_order(t,b,'POS-119','storefront','dine_in');
 for o in select unnest(array[qr,other,app.test_food_order(t,b,'POS-118','storefront','dine_in')]) loop
   select product_id into p from public.order_items where order_id=o limit 1;
   insert into public.recipes values(t,b,p,i);
   begin
     insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,notes,metadata,name,unit_price)
     values(bad,t,b,o,p,1,'เส้นเล็ก x2','{}','fixture',55);
     raise exception 'nonpilot legacy price boundary bypass accepted';
   exception when others then if sqlerrm not like 'UNTRUSTED_UNIT_PRICE:%' then raise; end if; end;
 end loop;
 update public.pos118_custom_food_policy set enabled=false where tenant_id=t and branch_id=b and device_id=d;
 legacy:=app.test_food_order(t,b,'POS-118','storefront','dine_in');
 select product_id into p from public.order_items where order_id=legacy limit 1;
 insert into public.recipes values(t,b,p,i);
 begin
   insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,notes,metadata,name,unit_price)
   values(bad,t,b,legacy,p,1,'เส้นเล็ก x2','{}','fixture',55);
   raise exception 'dormant surcharge accepted';
 exception when others then if sqlerrm not like 'UNTRUSTED_UNIT_PRICE:%' then raise; end if; end;
 if has_function_privilege('anon','app.pos118_catalog_surcharge_for_order(uuid,uuid,uuid,uuid,text)','EXECUTE') then raise exception 'anon helper privilege'; end if;
 raise notice 'POS118 authoritative catalog price + notes update + cancellation + nonpilot isolation PASS';
end;
$$;
set role authenticated;
do $$ begin
 begin
   perform app.pos118_catalog_surcharge_for_order('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b',gen_random_uuid(),gen_random_uuid(),null);
   raise exception 'unauthorized branch helper call accepted';
 exception when insufficient_privilege then null; end;
end; $$;
reset role;

-- Real scoped edit RPC against the disposable ledger. Same noodle selection
-- with two base prices must remain two lines, not merge into higher price.
do $$
declare
 t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 d uuid:='03af6b52-18e3-4a55-a480-8d10ba51d354'; o uuid; p uuid; i uuid; sid uuid; sh uuid; actor uuid; tid uuid;
 args jsonb; mode text; previous_count bigint;
begin
 update public.pos118_custom_food_policy set enabled=true where tenant_id=t and branch_id=b and device_id=d;
 foreach mode in array array['dine_in','takeaway'] loop
   o:=app.test_food_order(t,b,'POS-118',case when mode='dine_in' then 'storefront' else 'walk_home' end,mode,true);
   select x.session_id,x.shift_id into sid,sh from public.pos118_food_order_origin x where x.order_id=o;
   select ps.user_id into actor from public.pos_sessions ps where ps.id=sid;
   select ord.table_id into tid from public.orders ord where ord.id=o;

   select product_id into p from public.order_items oi where oi.order_id=o limit 1;
   i:=gen_random_uuid();
   insert into public.ingredients(id,tenant_id,branch_id,name,quantity_on_hand) values(i,t,b,'เส้นเล็ก',99);
   insert into public.recipes(tenant_id,branch_id,product_id,ingredient_id,quantity_per_item) values(t,b,p,i,1);
   insert into public.pos118_custom_ingredient_prices values(t,b,i,500);
   insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,ref_table,ref_id)
     values(t,b,i,'sale_deduction',-1,'orders',o);
   args:=jsonb_build_object('order_id',o,'actor_user_id',actor,'shift_id',sh,'order_type',mode,'table_id',tid,
     'app_total_amount',120,'discount_amount',0,'tax_total',0,'grand_total',120,'items',jsonb_build_array(
       jsonb_build_object('product_id',p,'quantity',1,'unit_price',55,'notes','เส้นเล็ก x2'),
       jsonb_build_object('product_id',p,'quantity',1,'unit_price',65,'notes','เส้นเล็ก x2')));
   perform * from public.replace_pos118_food_order_tx(sid,args);
   if (select count(*) from public.order_items where order_id=o and quantity>0)<>2
      or (select sum(line_total) from public.order_items where order_id=o)<>120
      or (select total_amount from public.orders where id=o)<>120
      or (select quantity_on_hand from public.ingredients where id=i)<>98
      or exists(select 1 from public.kitchen_tickets where order_id=o)
   then raise exception 'POS118_ATOMIC_EDIT_MISMATCH %',mode; end if;
   -- Failed quote must restore old rows, order and stock automatically.
   select count(*) into previous_count from public.order_items where order_id=o;
   begin
     perform * from public.replace_pos118_food_order_tx(sid,jsonb_set(args,'{items,1,unit_price}','64'));
     raise exception 'forged quote accepted';
   exception when others then if sqlerrm not like 'UNTRUSTED_POS118_INGREDIENT_PRICE:%' then raise; end if; end;
   if (select count(*) from public.order_items where order_id=o)<>previous_count
      or (select total_amount from public.orders where id=o)<>120
      or (select quantity_on_hand from public.ingredients where id=i)<>98 then raise exception 'POS118_EDIT_ROLLBACK_DRIFT'; end if;
   -- Repeated update must not charge stock twice; reducing one line restores stock.
   perform * from public.replace_pos118_food_order_tx(sid,args);
   if (select quantity_on_hand from public.ingredients where id=i)<>98 then raise exception 'POS118_EDIT_REPLAY_STOCK_DRIFT'; end if;
   args:=jsonb_set(jsonb_set(jsonb_set(args,'{items}',jsonb_build_array(args->'items'->0)),'{app_total_amount}','55'),'{grand_total}','55');
   perform * from public.replace_pos118_food_order_tx(sid,args);
   if (select quantity_on_hand from public.ingredients where id=i)<>99 or (select total_amount from public.orders where id=o)<>55 then
     raise exception 'POS118_STOCK_RESTORE_MISMATCH'; end if;
   -- The alternate legacy clear writer must reject this origin before mutating even when a different shift is presented.
   if mode='dine_in' then
     begin
       perform * from app.replace_queued_dine_in_order_tx(t,b,gen_random_uuid(),actor,o,tid,'[]',0,0,0,0,0,'[]');
       raise exception 'POS118_LEGACY_CLEAR_ACCEPTED';
     exception when others then
       if sqlerrm<>'POS118_REQUIRES_SCOPED_REPLACEMENT' then raise; end if;
     end;
     if (select quantity_on_hand from public.ingredients where id=i)<>99 or (select shift_id from public.orders where id=o)<>sh
       or (select total_amount from public.orders where id=o)<>55
     then raise exception 'POS118_LEGACY_CLEAR_DRIFT'; end if;
   end if;
   -- Add back after reduction, reduce again for takeaway, then cancel. Net-ledger restore must never exceed the initial on-hand stock.
   args:=jsonb_set(jsonb_set(jsonb_set(args,'{items,0,quantity}','2'),'{app_total_amount}','110'),'{grand_total}','110');
   perform * from public.replace_pos118_food_order_tx(sid,args);
   if (select quantity_on_hand from public.ingredients where id=i)<>98 then raise exception 'POS118_EDIT_ADD_BACK_DRIFT'; end if;
   if mode='takeaway' then
     args:=jsonb_set(jsonb_set(jsonb_set(args,'{items,0,quantity}','1'),'{app_total_amount}','55'),'{grand_total}','55');
     perform * from public.replace_pos118_food_order_tx(sid,args);
   end if;
   perform * from app.void_order_and_restore_stock_tx(t,b,o,actor,'fixture cancel',false);
   if (select quantity_on_hand from public.ingredients where id=i)<>100 or (select status from public.orders where id=o)<>'cancelled'
     or (select sum(quantity_delta) from public.stock_movements where ref_id=o and ingredient_id=i)<>0
   then raise exception 'POS118_CANCEL_NET_STOCK_DRIFT %',mode; end if;
   perform * from app.void_order_and_restore_stock_tx(t,b,o,actor,'fixture replay',false);
   if (select quantity_on_hand from public.ingredients where id=i)<>100 then raise exception 'POS118_CANCEL_REPLAY_DRIFT'; end if;

 end loop;
 if has_function_privilege('authenticated','public.replace_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
   or has_function_privilege('anon','public.replace_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
   or not has_function_privilege('service_role','public.replace_pos118_food_order_tx(uuid,jsonb)','EXECUTE')
 then raise exception 'POS118_REPLACE_PRIVILEGE_LEAK'; end if;
 raise notice 'POS118 dine-in/takeaway atomic replacement, price variants, rollback and stock ledger PASS';
end;
$$;

-- Regression: current main's unrelated wholesale permit must survive intact.
do $$
declare t uuid:='5abc8248-7218-43fa-8e93-a3c64b74b81e'; b uuid:='deb0edfd-28eb-4e4f-ac2b-b31521818f71';
  o uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); l uuid:=gen_random_uuid(); sh uuid:=gen_random_uuid();
begin
 insert into public.shifts values(sh,t,b,'RW-FIXTURE');
 insert into public.orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,status,request_id)
   values(o,t,b,sh,'wholesale','takeaway','walk_home','queued','rw-fixture');
 insert into public.products(id,tenant_id,branch_id,category,name,price) values(p,t,b,'fixture','wholesale fixture',50);
 begin
   insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,metadata)
     values(l,t,b,o,p,2,40,80,'ขายส่ง','{}');
   raise exception 'wholesale price without permit accepted';
 exception when others then if sqlerrm not like 'UNTRUSTED_UNIT_PRICE:%' then raise; end if; end;
 insert into app.suphalak_wholesale_permit_v1 values(txid_current(),'rw-fixture',1,p,2,40);
 insert into public.order_items(id,tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total,notes,metadata)
     values(l,t,b,o,p,2,40,80,'ขายส่ง','{}');
 if (select line_total from public.order_items where id=l)<>80 or exists(select 1 from app.suphalak_wholesale_permit_v1 where request_id='rw-fixture')
 then raise exception 'wholesale permit regression'; end if;
 raise notice 'Suphalak wholesale permit preservation PASS';
end; $$;

-- A same-branch non-POS118-origin order retains the legacy restore calculation.
do $$
declare t uuid:='81c69db0-930a-4312-9319-80fcf61b4449'; b uuid:='98845064-c288-42ad-bf7c-80185e40c90b';
 o uuid; i uuid:=gen_random_uuid();
begin
 o:=app.test_food_order(t,b,'POS-119','walk_home','takeaway',false);
 insert into public.ingredients(id,tenant_id,branch_id,quantity_on_hand) values(i,t,b,90);
 insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,ref_table,ref_id)
 values(t,b,i,'sale_deduction',-10,'orders',o),(t,b,i,'sale_void_restore',3,'orders',o);
 perform * from app.void_order_and_restore_stock_tx(t,b,o,null,'fixture legacy cancel',false);
 if (select quantity_on_hand from public.ingredients where id=i)<>100 then
   raise exception 'POS118_VOID_LEGACY_SCOPE_DRIFT';
 end if;
end;
$$;
