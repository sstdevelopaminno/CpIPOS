\set ON_ERROR_STOP on
savepoint rw_mobile_canonical_rehearsal;
-- Add only synthetic columns used by the mobile scope guard.
alter table public.pos_sessions add column metadata jsonb not null default '{}';
alter table public.branch_devices add column metadata jsonb not null default '{}';
alter table public.shifts add column metadata jsonb not null default '{}',add column opened_by uuid,add column opening_cash numeric;
\ir ../rw-mobile-canonical-checkout-rehearsal.sql
\ir ../rw-mobile-financial-reconciliation-rehearsal.sql

do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';owner_actor uuid:='00000000-0000-0000-0000-000000000031';a uuid:='00000000-0000-0000-0000-000000000a31';s uuid:='00000000-0000-0000-0000-000000000a32';d uuid:='00000000-0000-0000-0000-000000000a33';sh uuid:='00000000-0000-0000-0000-000000000a34';p uuid:='00000000-0000-0000-0000-000000000041';i uuid:='00000000-0000-0000-0000-000000000051';req uuid:='00000000-0000-0000-0000-000000000a35';retreq uuid:='00000000-0000-0000-0000-000000000a36';tax uuid:='00000000-0000-0000-0000-0000000009a1';rev text:='2026-12-03T06:00:00Z';lines jsonb;x jsonb;y jsonb;oid uuid;main_order uuid;main_result record;finance jsonb;
begin
 insert into app.rw_mobile_shared_release_rehearsal values(t,b);
 insert into public.users_profiles(id) values(a);
 insert into public.user_branch_roles values(t,b,a,'staff');
 insert into public.branch_devices(id,tenant_id,branch_id,device_code,status,is_active,is_locked,metadata) values(d,t,b,'FIXTURE-MOBILE','active',true,false,'{"mobile_counter":true}');
 insert into public.shifts(id,tenant_id,branch_id,status,device_code,opened_by,opening_cash,metadata) values(sh,t,b,'open','FIXTURE-MOBILE',a,100,jsonb_build_object('opened_via','mobile_counter_pilot','session_id',s));
 insert into public.pos_sessions(id,tenant_id,branch_id,user_id,role,device_id,device_code,shift_id,status,expires_at,metadata) values(s,t,b,a,'staff',d,'FIXTURE-MOBILE',sh,'active',now()+interval '1 hour','{"source":"mobile_counter_pilot"}');
 insert into public.pos_user_device_scopes values(t,b,a,'single_device',d);
 update public.tenant_subscription_contracts set metadata=metadata||jsonb_build_object('mobile_counter_pilot',jsonb_build_object('enabled',true,'branch_ids',jsonb_build_array(b))) where tenant_id=t;
 update public.products set price=9.30,metadata='{"rw_wholesale_price":9.20}',updated_at=rev::timestamptz where id=p;
 update public.ingredients set quantity_on_hand=10,avg_unit_cost=2 where id=i;
 lines:=jsonb_build_array(jsonb_build_object('product_id',p,'unit','piece','quantity',2,'revision',rev));
 -- Procurement remains forbidden for staff; revoked mobile rights never sell.
 begin perform public.rw_require_live_actor_v1(t,b,a,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin update public.branch_devices set metadata='{}' where id=d;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_MOBILE_SCOPE_DENIED' then raise;end if;end;
 begin update public.pos_sessions set metadata='{}' where id=s;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_MOBILE_SCOPE_DENIED' then raise;end if;end;
 begin update public.shifts set metadata='{}' where id=sh;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_MOBILE_SCOPE_DENIED' then raise;end if;end;
 begin update public.tenant_subscription_contracts set metadata=metadata-'mobile_counter_pilot' where tenant_id=t;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_MOBILE_SCOPE_DENIED' then raise;end if;end;
 begin update public.products set metadata='{"rw_wholesale_price":0}' where id=p;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_INVALID_PRICE' then raise;end if;end;
 begin perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,1860,2000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_QUOTE_CONFLICT' then raise;end if;end;
 if (select quantity_on_hand from public.ingredients where id=i)<>10 or exists(select 1 from public.rw_checkout_quotes where request_id=req) then raise exception 'RW_MOBILE_DENIAL_SIDE_EFFECT';end if;
 -- Register before dispatch; another pending payment on the same device is denied.
 if not(public.rw_cash_register_intent_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev) @> '{"registered":true,"duplicate":false}') then raise exception 'RW_MOBILE_REGISTER';end if;
 begin perform public.rw_cash_register_intent_v1(t,b,a,s,retreq,lines,1860,2000,'retail',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INTENT_PENDING' then raise;end if;end;
 begin perform app.rw_mobile_shift_reconcile_rehearsal(t,b,a,s,10000);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_MOBILE_SHIFT_PENDING_INTENT' then raise;end if;end;
 begin perform public.create_pos_order_tx(t,b,sh,a,'takeaway','pos',null,null,null,null,9.30,0,0,p_items=>jsonb_build_array(jsonb_build_object('product_id',p,'quantity',1,'unit_price',9.30)),p_request_id=>'mobile-legacy-bypass');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LEGACY_WRITE_DENIED' then raise;end if;end;
 x:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev);oid:=(x->>'orderId')::uuid;
 if not(x @> '{"paidMinor":1840,"changeMinor":160,"duplicate":false}') or (select quantity_on_hand from public.ingredients where id=i)<>8
 or not exists(select 1 from public.order_items where order_id=oid and product_id=p and quantity=2 and unit_price=9.20 and line_total=18.40)
 or not exists(select 1 from public.orders where id=oid and shift_id=sh and cashier_user_id=a and pos_session_id=s and status='completed')
 or (select count(*) from public.payments where order_id=oid and shift_id=sh and amount=18.40)<>1
 or (select count(*) from public.stock_movements where ref_id=oid and ingredient_id=i and quantity_delta=-2 and movement_type='sale_deduction')<>1 then raise exception 'RW_MOBILE_CANONICAL_EFFECTS';end if;
 -- Ordinary main counter can still sell at its regular price in the same branch.
 select * into strict main_result from public.create_pos_order_tx(t,b,'00000000-0000-0000-0000-000000000991',owner_actor,'takeaway','pos',null,null,null,null,9.30,0,0,p_items=>jsonb_build_array(jsonb_build_object('product_id',p,'quantity',1,'unit_price',9.30)),p_request_id=>'mobile-rehearsal-main');
 main_order:=main_result.order_id;
 perform public.complete_pos_payment_tx(t,b,main_order,owner_actor,'[{"method":"cash","amount":9.30}]','mobile-rehearsal-main-payment');
 if (select quantity_on_hand from public.ingredients where id=i)<>7 or not exists(select 1 from public.orders where id=main_order and status='completed') then raise exception 'RW_MOBILE_MAIN_COUNTER_EFFECT';end if;
 y:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev);
 if not(y @> '{"duplicate":true}') or y->>'orderId' is distinct from x->>'orderId' or (select quantity_on_hand from public.ingredients where id=i)<>7 or (select count(*) from public.payments where order_id=oid)<>1 then raise exception 'RW_MOBILE_CANONICAL_REPLAY';end if;
 -- Paid evidence is exact; wrong change, cross-device observations and tampering never clear pending.
 if not(public.rw_cash_reconcile_atomic_v1(t,b,a,s,req) @> jsonb_build_object('status','snapshot_paid','orderId',oid,'paidMinor',1840,'receivedMinor',2000,'changeMinor',160)) then raise exception 'RW_MOBILE_PAID_EVIDENCE';end if;
 if public.rw_cash_reconcile_atomic_v1(t,b,owner_actor,'00000000-0000-0000-0000-000000000992',req)->>'status'<>'unknown' then raise exception 'RW_MOBILE_CROSS_DEVICE_EVIDENCE';end if;
 begin perform public.rw_cash_ack_paid_v1(t,b,a,s,req,oid,1840,2000,159);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ACK_NOT_CONFIRMED' then raise;end if;end;
 begin update public.orders set notes='try to alter paid mobile' where id=oid;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LEGACY_MUTATION_DENIED' then raise;end if;end;
 update public.orders set notes='main counter remains editable' where id=main_order;
 if not(public.rw_cash_ack_paid_v1(t,b,a,s,req,oid,1840,2000,160) @> '{"status":"acknowledged_paid","duplicate":false}') or not(public.rw_cash_ack_paid_v1(t,b,a,s,req,oid,1840,2000,160) @> '{"duplicate":true}') then raise exception 'RW_MOBILE_ACK';end if;
 finance:=app.rw_mobile_shift_reconcile_rehearsal(t,b,a,s,11840);
 if not(finance @> '{"openingMinor":10000,"cashSalesMinor":1840,"expectedMinor":11840,"actualMinor":11840,"differenceMinor":0,"saleCount":1,"cashMatches":true,"closeAllowed":false}') then raise exception 'RW_MOBILE_FIRST_SHIFT_RECONCILE';end if;
 -- Retail mode remains retail for exactly the same legacy product.
 perform public.rw_cash_register_intent_v1(t,b,a,s,retreq,lines,1860,2000,'retail',tax,rev);
 x:=public.rw_checkout_cash_v1(t,b,a,s,retreq,lines,1860,2000,'retail',tax,rev);
 if not(x @> '{"paidMinor":1860,"changeMinor":140,"duplicate":false}') or (select quantity_on_hand from public.ingredients where id=i)<>5 or (select avg_unit_cost from public.ingredients where id=i)<>2 then raise exception 'RW_MOBILE_RETAIL_OR_COST';end if;
 perform public.rw_cash_ack_paid_v1(t,b,a,s,retreq,(x->>'orderId')::uuid,1860,2000,140);
 finance:=app.rw_mobile_shift_reconcile_rehearsal(t,b,a,s,13700);
 if not(finance @> '{"cashSalesMinor":3700,"expectedMinor":13700,"actualMinor":13700,"differenceMinor":0,"saleCount":2,"cashMatches":true,"closeAllowed":false}') then raise exception 'RW_MOBILE_SHIFT_RECONCILE';end if;
 if not(app.rw_mobile_shift_reconcile_rehearsal(t,b,a,s,13699) @> '{"differenceMinor":-1,"cashMatches":false,"closeAllowed":false}') then raise exception 'RW_MOBILE_SHIFT_DISCREPANCY';end if;
 if has_function_privilege('service_role','app.rw_mobile_shift_reconcile_rehearsal(uuid,uuid,uuid,uuid,bigint)','execute') then raise exception 'RW_MOBILE_SHIFT_ACL';end if;
end $test$;
rollback to savepoint rw_mobile_canonical_rehearsal;
release savepoint rw_mobile_canonical_rehearsal;
select 'RW MOBILE LEGACY STAFF CASH / MAIN COUNTER / STOCK / ACK / SHIFT RECONCILIATION (ROLLBACK ONLY) PASSED';
