\set ON_ERROR_STOP on
-- Synthetic A1-A7 transactional rehearsal. Must run inside the A6 rollback-only
-- test after the hard-fence checks. Never run on a linked or live database.
do $guard$ begin
 if current_database()<>'rw_registered_migration_test'
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'CPI_RW_REGISTERED_MIGRATION_DISPOSABLE'
 or exists(select 1 from public.rw_checkout_release) or exists(select 1 from app.rw_mobile_shared_release_v1)
 or not exists(select 1 from pg_constraint where conrelid='public.rw_checkout_release'::regclass and conname='rw_checkout_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false')
 or not exists(select 1 from public.tenants where id='00000000-0000-0000-0000-000000000001')
 then raise exception 'RW_TRIAL_E2E_DISPOSABLE_REQUIRED';end if;
end $guard$;
savepoint rw_trial_e2e;
-- Test-only temporary release/trigger wiring, reverted before returning.
alter table public.rw_checkout_release drop constraint rw_checkout_install_empty_fence,drop constraint rw_checkout_foundation_dormant;
alter table app.rw_mobile_shared_release_v1 drop constraint rw_mobile_install_empty_fence;
alter table app.rw_mobile_close_receipts_v1 drop constraint rw_mobile_install_empty_fence;
alter table public.rw_cash_intents_v1 drop constraint rw_recovery_install_empty_fence;
alter table public.rw_cash_resolution_audit_v1 drop constraint rw_recovery_install_empty_fence;
alter table public.rw_cash_cancel_audit_v1 drop constraint rw_recovery_install_empty_fence;
create trigger rw_exclusive_order_insert_v1 before insert on public.orders for each row execute function app.rw_exclusive_insert_fence_v1();
create trigger rw_exclusive_payment_insert_v1 before insert on public.payments for each row execute function app.rw_exclusive_insert_fence_v1();
create trigger rw_exclusive_item_insert_v1 before insert on public.order_items for each row execute function app.rw_exclusive_insert_fence_v1();
create trigger rw_exclusive_order_mutation_v1 before update or delete on public.orders for each row execute function app.rw_exclusive_mutation_fence_v1();
create trigger rw_exclusive_payment_mutation_v1 before update or delete on public.payments for each row execute function app.rw_exclusive_mutation_fence_v1();
create trigger rw_exclusive_item_mutation_v1 before update or delete on public.order_items for each row execute function app.rw_exclusive_mutation_fence_v1();
create trigger rw_registered_quote_insert_v1 before insert on public.rw_checkout_quotes for each row execute function app.rw_registered_quote_fence_v1();

do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';owner_actor uuid:='00000000-0000-0000-0000-000000000031';
 a uuid:='00000000-0000-0000-0000-000000000a31';s uuid:='00000000-0000-0000-0000-000000000a32';d uuid:='00000000-0000-0000-0000-000000000a33';sh uuid:='00000000-0000-0000-0000-000000000a34';
 p uuid:='00000000-0000-0000-0000-000000000041';i uuid:='00000000-0000-0000-0000-000000000051';tax uuid:='00000000-0000-0000-0000-0000000009a1';
 req uuid:=gen_random_uuid();other_req uuid:=gen_random_uuid();cancel_req uuid:=gen_random_uuid();pending_req uuid:=gen_random_uuid();cancel_stamp timestamptz;rev text:='2026-12-03T06:00:00Z';expiry timestamptz:=clock_timestamp()+interval '2 hours';expired_at timestamptz;lines jsonb;x jsonb;y jsonb;oid uuid;main_order uuid;main_result record;
begin
 insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref) values(t,b,'readiness',owner_actor,'SYNTHETIC trial');
 insert into public.rw_checkout_release(tenant_id,branch_id,checkout_enabled,payment_enabled,approval_ref,approved_by) values(t,b,true,true,'SYNTHETIC trial',owner_actor);
 insert into app.rw_mobile_shared_release_v1 values(t,b);
 insert into public.users_profiles(id) values(a);
 insert into public.user_branch_roles values(t,b,a,'staff');
 insert into public.branch_devices(id,tenant_id,branch_id,device_code,status,is_active,is_locked,metadata) values(d,t,b,'FIXTURE-TRIAL','active',true,false,'{"mobile_counter":true}');
 insert into public.shifts(id,tenant_id,branch_id,status,device_code,opened_by,opening_cash,metadata) values(sh,t,b,'open','FIXTURE-TRIAL',a,100,jsonb_build_object('opened_via','mobile_counter_pilot','session_id',s));
 insert into public.pos_sessions(id,tenant_id,branch_id,user_id,role,device_id,device_code,shift_id,status,expires_at,metadata) values(s,t,b,a,'staff',d,'FIXTURE-TRIAL',sh,'active',expiry,'{"source":"mobile_counter_pilot"}');
 insert into public.pos_user_device_scopes values(t,b,a,'single_device',d);
 update public.tenant_subscription_contracts set status='trial',amount_per_cycle=0,started_at=clock_timestamp()-interval '1 day',ended_at=expiry,
 metadata=metadata||jsonb_build_object('mobile_counter_pilot',jsonb_build_object('enabled',true,'trial_sales_enabled',true,'branch_ids',jsonb_build_array(b))) where tenant_id=t;
 update public.tenant_data_lifecycle set lifecycle_status='trial',trial_expires_at=expiry,payment_review_status='none' where tenant_id=t;
 update public.tenant_subscription_runtime set lifecycle_status='trial',expires_at=expiry where tenant_id=t;
 update public.tenants set display_name='Fixture Trial Shop',name='Fixture Trial Shop' where id=t;
 update public.branches set name='Fixture Branch' where id=b;
 update public.products set name='Fixture product',price=9.30,metadata='{"rw_wholesale_price":9.20}',updated_at=rev::timestamptz where id=p;
 update public.ingredients set quantity_on_hand=10,avg_unit_cost=2 where id=i;
 insert into public.tenant_tax_settings values(tax,t,b,false,'net_after_discount',rev::timestamptz);
 lines:=jsonb_build_array(jsonb_build_object('product_id',p,'unit','piece','quantity',2,'revision',rev));
 if not app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,s) then raise exception 'RW_TRIAL_E2E_SEED';end if;
 -- Historical no-quote intents are review evidence, never sale permission.
 begin
  if not(public.rw_cash_register_intent_v1(t,b,a,s,cancel_req,lines,1840,2000,'wholesale',tax,rev) @> '{"registered":true}') then raise exception 'RW_TRIAL_CANCEL_FIXTURE';end if;
  cancel_stamp:=clock_timestamp();
  -- Synthetic historical operator evidence only; no grant/cancellation API change.
  insert into public.rw_cash_cancel_audit_v1(tenant_id,branch_id,request_id,actor_id,session_id,device_id,shift_id,request_hash,reason,cash_disposition,created_at)
   select tenant_id,branch_id,request_id,actor_id,session_id,device_id,shift_id,request_hash,'Synthetic historical cancellation','not_received',cancel_stamp from public.rw_cash_intents_v1 where request_id=cancel_req;
  update public.rw_cash_intents_v1 set resolved_at=cancel_stamp where request_id=cancel_req;
  if not(public.rw_cash_register_intent_v1(t,b,a,s,pending_req,lines,1840,2000,'wholesale',tax,rev) @> '{"registered":true}') then raise exception 'RW_TRIAL_PENDING_FIXTURE';end if;
  expired_at:=clock_timestamp();
  update public.tenant_subscription_contracts set ended_at=expired_at where tenant_id=t;
  update public.tenant_data_lifecycle set lifecycle_status='expired',trial_expires_at=expired_at where tenant_id=t;
  update public.tenant_subscription_runtime set lifecycle_status='expired',expires_at=expired_at where tenant_id=t;
  if not(app.rw_mobile_expired_trial_payment_evidence_v1(t,b,a,s,cancel_req) @> '{"status":"cancelled_uncommitted","readOnly":true,"operatorReviewRequired":true}')
   or not(app.rw_mobile_expired_trial_payment_evidence_v1(t,b,a,s,pending_req) @> '{"status":"registered_unknown","readOnly":true,"operatorReviewRequired":true}')
   or app.rw_mobile_expired_trial_payment_evidence_v1(t,b,a,gen_random_uuid(),pending_req)->>'status'<>'unknown'
   or app.rw_mobile_expired_trial_payment_evidence_v1(t,gen_random_uuid(),a,s,cancel_req)->>'status'<>'unknown' then raise exception 'RW_TRIAL_NO_QUOTE_EVIDENCE';end if;
  update public.rw_cash_cancel_audit_v1 set session_id=gen_random_uuid() where request_id=cancel_req;
  if app.rw_mobile_expired_trial_payment_evidence_v1(t,b,a,s,cancel_req)->>'status'<>'review_required' then raise exception 'RW_TRIAL_CANCEL_EVIDENCE_SCOPE';end if;
  update public.rw_cash_intents_v1 set request_hash=repeat('0',64) where request_id=pending_req;
  if app.rw_mobile_expired_trial_payment_evidence_v1(t,b,a,s,pending_req)->>'status'<>'review_required' then raise exception 'RW_TRIAL_PENDING_EVIDENCE_HASH';end if;
  if exists(select 1 from public.rw_checkout_quotes where request_id in(cancel_req,pending_req)) or exists(select 1 from public.orders where request_id in('rw-live:'||cancel_req::text,'rw-live:'||pending_req::text)) or (select quantity_on_hand from public.ingredients where id=i)<>10 then raise exception 'RW_TRIAL_NO_QUOTE_SIDE_EFFECT';end if;
  raise notice 'RW_TRIAL_EXPIRED_NO_QUOTE_HISTORICAL_EVIDENCE_PASS';
  raise exception using errcode='ZX002',message='TEST_ROLLBACK_NO_QUOTE';
 exception when sqlstate 'ZX002' then null;end;
 if not(public.rw_cash_register_intent_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev) @> '{"registered":true,"duplicate":false}') then raise exception 'RW_TRIAL_REGISTER';end if;
 if not(public.rw_cash_register_intent_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev) @> '{"duplicate":true}') then raise exception 'RW_TRIAL_INTENT_REPLAY';end if;
 begin perform public.rw_mobile_atomic_close_v1(t,b,a,s,10000);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_MOBILE_SHIFT_PENDING_INTENT' then raise;end if;end;
 x:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev);oid:=(x->>'orderId')::uuid;
 if not(x @> '{"paidMinor":1840,"changeMinor":160,"duplicate":false}') or (select quantity_on_hand from public.ingredients where id=i)<>8
 or not exists(select 1 from public.order_items where order_id=oid and product_id=p and quantity=2 and unit_price=9.20 and line_total=18.40)
 or not exists(select 1 from public.orders where id=oid and shift_id=sh and cashier_user_id=a and pos_session_id=s and status='completed')
 or (select count(*) from public.payments where order_id=oid and shift_id=sh and amount=18.40)<>1
 or (select count(*) from public.stock_movements where ref_id=oid and ingredient_id=i and quantity_delta=-2 and movement_type='sale_deduction')<>1 then raise exception 'RW_TRIAL_CANONICAL_EFFECTS';end if;
 y:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev);
 if not(y @> '{"duplicate":true}') or y->>'orderId' is distinct from oid::text then raise exception 'RW_TRIAL_REPLAY';end if;
 if not(public.rw_cash_reconcile_atomic_v1(t,b,a,s,req) @> jsonb_build_object('status','snapshot_paid','orderId',oid,'paidMinor',1840,'receivedMinor',2000,'changeMinor',160)) then raise exception 'RW_TRIAL_PAID_EVIDENCE';end if;
 begin perform public.rw_cash_ack_paid_v1(t,b,a,s,req,oid,1840,2000,159);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ACK_NOT_CONFIRMED' then raise;end if;end;
 -- Expiry while an already-committed payment awaits ACK: all operator mutation
 -- paths fail closed and preserve evidence for a future reviewed recovery.
 begin
  expired_at:=clock_timestamp();
  update public.tenant_subscription_contracts set ended_at=expired_at where tenant_id=t;
  update public.tenant_data_lifecycle set lifecycle_status='expired',trial_expires_at=expired_at where tenant_id=t;
  update public.tenant_subscription_runtime set lifecycle_status='expired',expires_at=expired_at where tenant_id=t;
  begin perform public.rw_cash_register_intent_v1(t,b,a,s,other_req,lines,1840,2000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_RECONCILE_SCOPE_DENIED' then raise;end if;end;
  begin perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,1840,2000,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm not in ('RW_MOBILE_SCOPE_DENIED','RW_LIVE_CONTRACT_DENIED','RW_LIVE_AUTHORIZATION_EXPIRED') then raise;end if;end;
  begin perform public.rw_cash_ack_paid_v1(t,b,a,s,req,oid,1840,2000,160);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_RECONCILE_SCOPE_DENIED' then raise;end if;end;
  begin perform public.rw_mobile_atomic_close_v1(t,b,a,s,11840);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_RECONCILE_SCOPE_DENIED' then raise;end if;end;
  if not(app.rw_mobile_expired_trial_payment_evidence_v1(t,b,a,s,req) @> jsonb_build_object('status','snapshot_paid','readOnly',true,'operatorReviewRequired',true,'orderId',oid,'paidMinor',1840,'changeMinor',160)) then raise exception 'RW_TRIAL_EXPIRED_EVIDENCE';end if;
  if app.rw_mobile_expired_trial_payment_evidence_v1(t,b,a,s,other_req)->>'status'<>'unknown' or app.rw_mobile_expired_trial_payment_evidence_v1(t,b,a,gen_random_uuid(),req)->>'status'<>'unknown' then raise exception 'RW_TRIAL_EXPIRED_SCOPE_LEAK';end if;
  if (select count(*) from public.payments where order_id=oid)<>1 or (select quantity_on_hand from public.ingredients where id=i)<>8
   or not exists(select 1 from public.rw_cash_intents_v1 where request_id=req and resolved_at is null) or exists(select 1 from public.rw_cash_intents_v1 where request_id=other_req) then raise exception 'RW_TRIAL_EXPIRY_CHANGED_EVIDENCE';end if;
  raise exception using errcode='ZX001',message='TEST_ROLLBACK_EXPIRY';
 exception when sqlstate 'ZX001' then null;end;
 -- Original counter still uses the legacy path in this same branch.
 select * into strict main_result from public.create_pos_order_tx(t,b,'00000000-0000-0000-0000-000000000991',owner_actor,'takeaway','pos',null,null,null,null,9.30,0,0,p_items=>jsonb_build_array(jsonb_build_object('product_id',p,'quantity',1,'unit_price',9.30)),p_request_id=>'trial-e2e-main');
 main_order:=main_result.order_id;
 perform public.complete_pos_payment_tx(t,b,main_order,owner_actor,'[{"method":"cash","amount":9.30}]','trial-e2e-main-payment');
 if (select quantity_on_hand from public.ingredients where id=i)<>7 or not exists(select 1 from public.orders where id=main_order and status='completed') then raise exception 'RW_TRIAL_MAIN_COUNTER_REGRESSION';end if;
 if not(public.rw_cash_ack_paid_v1(t,b,a,s,req,oid,1840,2000,160) @> '{"status":"acknowledged_paid","duplicate":false}') or not(public.rw_cash_ack_paid_v1(t,b,a,s,req,oid,1840,2000,160) @> '{"duplicate":true}') then raise exception 'RW_TRIAL_ACK';end if;
 begin perform public.rw_mobile_atomic_close_v1(t,b,a,s,11839);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_MOBILE_CLOSE_CASH_MISMATCH' then raise;end if;end;
 x:=public.rw_mobile_atomic_close_v1(t,b,a,s,11840);
 if not(x @> '{"closed":true,"openingMinor":10000,"cashSalesMinor":1840,"expectedMinor":11840,"actualMinor":11840,"saleCount":1}') then raise exception 'RW_TRIAL_CLOSE';end if;
 y:=public.rw_mobile_close_receipt_v1(t,b,a,s,sh);
 if not(y @> '{"status":"closed","readOnly":true,"closed":true,"actualMinor":11840}') or app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,s)
 or (select shift_id from public.pos_sessions where id=s) is not null
 or (select count(*) from app.rw_mobile_close_receipts_v1 where shift_id=sh)<>1 then raise exception 'RW_TRIAL_CLOSE_RECEIPT';end if;
 raise notice 'RW_TRIAL_E2E_CURRENT_TRIAL_CASH_REPLAY_MAIN_STOCK_ACK_CLOSE_AND_EXPIRY_READONLY_EVIDENCE_PASS';
end $test$;
rollback to savepoint rw_trial_e2e;
release savepoint rw_trial_e2e;
-- No released rows or synthetic triggers may escape test savepoint.
do $verify$ begin
 if exists(select 1 from public.rw_checkout_release) or exists(select 1 from app.rw_mobile_shared_release_v1)
 or exists(select 1 from public.rw_checkout_quotes) or exists(select 1 from public.rw_cash_intents_v1) or exists(select 1 from app.rw_mobile_close_receipts_v1)
 or exists(select 1 from pg_trigger where not tgisinternal and tgname in ('rw_exclusive_order_insert_v1','rw_exclusive_payment_insert_v1','rw_exclusive_item_insert_v1','rw_registered_quote_insert_v1','rw_exclusive_order_mutation_v1','rw_exclusive_payment_mutation_v1','rw_exclusive_item_mutation_v1')) then raise exception 'RW_TRIAL_E2E_ROLLBACK';end if;
end $verify$;
