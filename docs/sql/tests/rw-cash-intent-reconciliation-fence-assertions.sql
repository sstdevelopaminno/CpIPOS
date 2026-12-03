\ir ../rw-cash-intent-reconciliation-fence-rehearsal.sql
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';s uuid:='00000000-0000-0000-0000-000000000992';req uuid:='00000000-0000-0000-0000-0000000009d1';tax uuid:='00000000-0000-0000-0000-0000000009a1';rev text:='2026-12-03T06:00:00Z';lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","unit":"carton","quantity":1,"revision":"2026-12-03T06:00:00Z"}]';x jsonb;oid uuid;new_session uuid:='00000000-0000-0000-0000-0000000009d2';
begin
 if has_function_privilege('service_role','public.rw_cash_register_intent_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)','execute') or has_function_privilege('authenticated','public.rw_cash_reconcile_atomic_v1(uuid,uuid,uuid,uuid,uuid)','execute') or has_table_privilege('service_role','public.rw_cash_intents_v1','insert') then raise exception 'RW_INTENT_ACL_LEAK';end if;
 if public.rw_cash_reconcile_atomic_v1(t,b,a,s,req)->>'status'<>'unknown' then raise exception 'RW_ABSENT_STATUS';end if;
 x:=public.rw_cash_register_intent_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 if not(x @> '{"registered":true,"duplicate":false}') then raise exception 'RW_REGISTER';end if;
 if not(public.rw_cash_register_intent_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev) @> '{"duplicate":true}') then raise exception 'RW_REGISTER_REPLAY';end if;
 begin perform public.rw_cash_ack_paid_v1(t,b,a,s,req,new_session,3150,3500,350);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ACK_NOT_CONFIRMED' then raise;end if;end;
 if public.rw_cash_reconcile_atomic_v1(t,b,a,s,req)->>'status'<>'registered_unknown' or jsonb_array_length(public.rw_cash_pending_v1(t,b,a,s))<>1 then raise exception 'RW_PENDING_STATUS';end if;
 begin perform public.rw_cash_register_intent_v1(t,b,a,s,req,lines,3150,3600,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INTENT_CONFLICT' then raise;end if;end;
 begin perform public.rw_cash_register_intent_v1(t,b,a,s,new_session,lines,3150,3500,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INTENT_PENDING' then raise;end if;end;
 begin perform public.create_pos_order_tx(t,b,'00000000-0000-0000-0000-000000000991',a,'takeaway','pos',null,null,null,null,37.5,0,0,p_items=>'[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":6,"unit_price":6.25}]',p_request_id=>'legacy-fence-test');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LEGACY_WRITE_DENIED' then raise;end if;end;
 begin perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3600,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INTENT_CONFLICT' then raise;end if;end;
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>12 or exists(select 1 from public.orders where request_id='rw-live:'||req::text) then raise exception 'RW_INTENT_ROLLBACK';end if;
 x:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);oid:=(x->>'orderId')::uuid;
 if not(public.rw_cash_reconcile_atomic_v1(t,b,a,s,req) @> jsonb_build_object('status','snapshot_paid','orderId',oid,'paidMinor',3150,'changeMinor',350)) then raise exception 'RW_ATOMIC_PAID';end if;
 if not(public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev) @> '{"duplicate":true}') or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>6 then raise exception 'RW_INTENT_REPLAY';end if;
 insert into public.pos_sessions select new_session,tenant_id,branch_id,user_id,role,device_id,device_code,shift_id,status,expires_at,revoked_at from public.pos_sessions where id=s;
 if public.rw_cash_reconcile_atomic_v1(t,b,a,new_session,req)->>'status'<>'snapshot_paid' then raise exception 'RW_NEW_SESSION_READ';end if;
 update public.pos_sessions set revoked_at=clock_timestamp() where id=s;
 begin perform public.rw_cash_reconcile_atomic_v1(t,b,a,s,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_RECONCILE_SCOPE_DENIED' then raise;end if;end;
 -- Tampered evidence must not release the device (rollback the injected corruption).
 begin
  update public.rw_checkout_tenders set tender_hash=repeat('0',64) where tenant_id=t and branch_id=b and request_id=req;
  if public.rw_cash_reconcile_atomic_v1(t,b,a,new_session,req)->>'status'<>'review_required' then raise exception 'RW_ATOMIC_TAMPER';end if;
  perform public.rw_cash_ack_paid_v1(t,b,a,new_session,req,oid,3150,3500,350);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_ACK_NOT_CONFIRMED' then raise;end if;end;
 begin update public.orders set notes='legacy bypass' where id=oid;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LEGACY_MUTATION_DENIED' then raise;end if;end;
 begin update public.payments set amount=1 where order_id=oid;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LEGACY_MUTATION_DENIED' then raise;end if;end;
 begin insert into public.order_items(tenant_id,branch_id,order_id,product_id,quantity,unit_price,line_total) values(t,b,oid,'00000000-0000-0000-0000-000000000041',1,6.25,6.25);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm not in ('RW_LEGACY_WRITE_DENIED','RW_LIVE_PRICE_PERMIT_REQUIRED') then raise;end if;end;
 begin delete from public.order_items where order_id=oid;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LEGACY_MUTATION_DENIED' then raise;end if;end;
 begin perform public.rw_cash_ack_paid_v1(t,b,a,new_session,req,oid,3150,3500,349);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ACK_NOT_CONFIRMED' then raise;end if;end;
 if jsonb_array_length(public.rw_cash_pending_v1(t,b,a,new_session))<>1 then raise exception 'RW_ACK_PREMATURE_CLEAR';end if;
 x:=public.rw_cash_ack_paid_v1(t,b,a,new_session,req,oid,3150,3500,350);
 if not(x @> '{"status":"acknowledged_paid","duplicate":false}') or jsonb_array_length(public.rw_cash_pending_v1(t,b,a,new_session))<>0 then raise exception 'RW_ACK_RELEASE';end if;
 if not(public.rw_cash_ack_paid_v1(t,b,a,new_session,req,oid,3150,3500,350) @> '{"duplicate":true}') or (select count(*) from public.rw_cash_resolution_audit_v1 where request_id=req)<>1 then raise exception 'RW_ACK_REPLAY';end if;
 if not(public.rw_cash_register_intent_v1(t,b,a,new_session,'00000000-0000-0000-0000-0000000009d3',lines,3150,3500,'wholesale',tax,rev) @> '{"registered":true}') then raise exception 'RW_NEXT_INTENT';end if;
 if (select count(*) from public.rw_cash_intents_v1 where tenant_id=t and branch_id=b)<>2 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>6 then raise exception 'RW_ACK_SIDE_EFFECT';end if;
end $test$;
select 'RW REGISTER / ATOMIC SNAPSHOT / LEGACY INSERT FENCE REHEARSAL PASSED';
select 'RW AUDITED ACK / LEGACY MUTATION FENCE REHEARSAL PASSED';
