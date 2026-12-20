-- Runs only in disposable fixture after the guarded proposal.
CREATE OR REPLACE FUNCTION app.test_food_order(t uuid,b uuid,dev text,chan text,kind text) RETURNS uuid LANGUAGE plpgsql AS $$
declare o uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); z uuid:=gen_random_uuid();
begin
 insert into public.shifts values(s,t,b,dev);
 insert into public.orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,status) values(o,t,b,s,'fixture',kind,chan,'queued');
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
 old_order uuid; direct_order uuid; other_order uuid; take_order uuid; qr_order uuid; mode_order uuid; p uuid;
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
 direct_order:=app.test_food_order(t,b,'POS-118','storefront','dine_in');
 select product_id into p from public.order_items where order_id=direct_order limit 1;
 insert into public.order_items values(gen_random_uuid(),t,b,direct_order,p,2,'extra','{}','fixture');
 perform * from app.enqueue_kitchen_order(t,b,direct_order,'manual-add','add',null);
 update public.orders set status='cancelled' where id=direct_order;
 if exists(select 1 from public.kitchen_tickets where order_id=direct_order) then raise exception 'direct store kitchen leaked'; end if;
 take_order:=app.test_food_order(t,b,'POS-118','walk_home','takeaway');
 if exists(select 1 from public.kitchen_tickets where order_id=take_order) then raise exception 'takeaway kitchen leaked'; end if;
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
 mode_order:=app.test_food_order(t,b,'POS-118','storefront','delivery');
 if not exists(select 1 from public.kitchen_tickets where order_id=mode_order) then raise exception 'other mode affected'; end if;
 -- Ingredient constraint rejects off-scope and negative amounts.
 insert into public.ingredients values(gen_random_uuid(),t,b,500);
 begin
   insert into public.ingredients values(gen_random_uuid(),other_t,b,500);
   raise exception 'other tenant ingredient price not rejected';
 exception when check_violation then null; end;
 begin
   insert into public.ingredients values(gen_random_uuid(),t,b,-1);
   raise exception 'negative ingredient price not rejected';
 exception when check_violation then null; end;
 begin
   insert into public.pos118_custom_food_policy values(t,other_b,d,true);
   raise exception 'other branch policy not rejected';
 exception when check_violation then null; end;
 raise notice 'POS118 scoped policy, default-off, trigger insertion/add/cancel, legacy and other-scope, RLS privileges and surcharge constraints PASS';
end;
$$;
