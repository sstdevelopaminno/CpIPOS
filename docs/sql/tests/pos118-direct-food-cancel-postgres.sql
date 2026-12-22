-- Disposable-only print attempts shape. Current PRIMARY claim/ACK/FAIL
-- locks the parent print job before recording/updating an attempt. Simulate
-- each authoritative state; no worker, device, live order or physical print.
alter table public.print_jobs add column printed_at timestamptz,add column agent_attempt_id text;
create table public.print_job_attempts(
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,
 print_job_id uuid not null references public.print_jobs(id),agent_id uuid not null,
 agent_attempt_id text not null,attempt_no int not null,status text not null,
 claimed_at timestamptz default now(),lease_expires_at timestamptz,completed_at timestamptz);
grant select,insert,update,delete on public.print_job_attempts to service_role;
\ir ../../ops/pos118-direct-food-cancel-schema-candidate.sql
do $$ begin
 if has_function_privilege('authenticated','public.pos118_cancel_direct_food_order_v1(uuid,uuid,uuid,bigint,text,boolean,boolean,text)','EXECUTE')
 or has_function_privilege('anon','public.pos118_cancel_direct_food_order_v1(uuid,uuid,uuid,bigint,text,boolean,boolean,text)','EXECUTE')
 or has_table_privilege('authenticated','app.pos118_direct_food_cancel_audit_v1','SELECT,INSERT')
 or has_table_privilege('service_role','app.pos118_direct_food_cancel_audit_v1','UPDATE,DELETE')
 then raise exception 'POS118 direct cancel ACL bypass'; end if;
end $$;
begin;
set local role service_role;
do $$
declare s uuid:='00000000-0000-0000-0000-000000000004'; t uuid:='81c69db0-930a-4312-9319-80fcf61b4449';
 b uuid:='98845064-c288-42ad-bf7c-80185e40c90b'; tbl uuid:='00000000-0000-0000-0000-000000000040';
 profile uuid:='684da171-58d4-40b8-a298-74bc14676693'; dev uuid:='9deffcdf-a4a6-4f9d-b2aa-6a335a4ec5dc';
 assignment uuid:='3e7639be-c3c5-4651-a471-3b661f31e02f'; req uuid:=gen_random_uuid();
 mixed jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000032","price_kind":"regular","quantity":2,"policy_revision":5,"selection":{"choices":[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000007","quantity":2}],"expected_unit_satang":9400}},{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":3,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
 r jsonb; oid uuid; jid uuid; attempt text:='synthetic-attempt'; agent uuid:=gen_random_uuid();
 original_session uuid:=gen_random_uuid(); ing uuid:='00000000-0000-0000-0000-000000000007';
 before_stock numeric; after_stock numeric; restored_count bigint; other_job uuid;
begin
 update public.ingredients set quantity_on_hand=100 where tenant_id=t and branch_id=b;
 update app.pos118_refund_pin_limits_v1 set window_started_at=statement_timestamp()-interval '2 minutes';
 insert into public.printer_profiles values(profile,t,b,'receipt','BLUETOOTH_BRIDGE',80,true);
 insert into public.printer_devices values(dev,t,b,profile,'POS-118',true,'online','bluetooth',80);
 insert into public.printer_device_assignments values(assignment,t,b,dev,'kitchen','',true,1);
 select quantity_on_hand into before_stock from ingredients where id=ing;
 r:=public.pos118_create_direct_food_order_v1(s,gen_random_uuid(),'dine_in',tbl,mixed,0,26300);
 oid:=(r->>'order_id')::uuid; jid:=(r->>'print_job_id')::uuid;
 begin
  perform public.pos118_cancel_direct_food_order_v1(gen_random_uuid(),oid,req,26300,'Synthetic',true,false,'529104');
  raise exception 'Foreign session cancellation accepted';
 exception when others then if sqlerrm<>'POS118_DIRECT_CANCEL_SCOPE_DENIED' then raise; end if; end;
 begin
  perform public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Synthetic',false,false,'529104');
  raise exception 'Unconfirmed funds cancellation accepted';
 exception when others then if sqlerrm<>'POS118_DIRECT_CANCEL_INVALID' then raise; end if; end;
 begin
  perform public.pos118_cancel_direct_food_order_v1(s,oid,req,26299,'Synthetic',true,false,'529104');
  raise exception 'Stale total cancellation accepted';
 exception when others then if sqlerrm<>'POS118_DIRECT_CANCEL_UNPAID_REQUIRED' then raise; end if; end;
 r:=public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Synthetic',true,false,'000000');
 if r->>'status'<>'pin_rejected' or (select status from print_jobs where id=jid)<>'pending'
 or exists(select 1 from app.pos118_direct_food_cancel_audit_v1 where order_id=oid)
 then raise exception 'Wrong PIN changed print or audit'; end if;
 r:=public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Synthetic',true,false,'529104');
 if r->>'disposition'<>'suppressed_unattempted' or (r->>'duplicate_request')::boolean
 or (select status from orders where id=oid)<>'cancelled'
 or (select status from print_jobs where id=jid)<>'failed'
 or (select last_error from print_jobs where id=jid)<>'POS118_CANCELLED_BEFORE_PRINT'
 or (select status from dining_tables where id=tbl)<>'available'
 or (select quantity_on_hand from ingredients where id=ing)<>before_stock
 or (select count(*) from print_jobs where order_id=oid)<>1
 or not exists(select 1 from app.pos118_direct_food_cancel_audit_v1 where order_id=oid and request_id=req and no_funds_confirmed)
 then raise exception 'Unattempted cancellation did not reconcile table, print and stock'; end if;
 select count(*) into restored_count from stock_movements where ref_id=oid;
 r:=public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Synthetic',true,false,'529104');
 if not (r->>'duplicate_request')::boolean or (select count(*) from stock_movements where ref_id=oid)<>restored_count
 then raise exception 'Cancellation replay restored stock twice'; end if;
 begin
  perform public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Different reason',true,false,'529104');
  raise exception 'Changed cancellation replay accepted';
 exception when others then if sqlerrm<>'POS118_DIRECT_CANCEL_RETRY_CONFLICT' then raise; end if; end;
 begin
  update print_jobs set status='pending' where id=jid;
  raise exception 'Cancelled job was requeued';
 exception when others then if sqlerrm<>'POS118_CANCELLED_FOOD_PRINT_IMMUTABLE' then raise; end if; end;
 begin
  insert into print_jobs(tenant_id,branch_id,order_id,status,payload_json) values(t,b,oid,'pending','{"document_type":"food_order"}');
  raise exception 'Cancelled food job cloned';
 exception when others then if sqlerrm<>'POS118_CANCELLED_FOOD_PRINT_IMMUTABLE' then raise; end if; end;
 -- A legacy/unrelated job remains mutable even in the same branch.
 insert into print_jobs(tenant_id,branch_id,status,payload_json) values(t,b,'pending','{}') returning id into other_job;
 update print_jobs set status='printed' where id=other_job;
 if (select status from print_jobs where id=other_job)<>'printed' then raise exception 'Other job changed'; end if;
 -- Another active cashier may not be taken over. After session expiry,
 -- recover the actual confirmed food bill without changing original identity.
 insert into pos_sessions(id,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,shift_id)
 select original_session,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,shift_id from pos_sessions where id=s;
 r:=public.pos118_create_direct_food_order_v1(original_session,gen_random_uuid(),'takeaway',null,mixed,0,26300);
 oid:=(r->>'order_id')::uuid; jid:=(r->>'print_job_id')::uuid; req:=gen_random_uuid();
 begin
  perform public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Synthetic orphan',true,false,'529104');
  raise exception 'Active cashier takeover accepted';
 exception when others then if sqlerrm<>'POS118_DIRECT_CANCEL_SESSION_ACTIVE' then raise; end if; end;
 update pos_sessions set expires_at=statement_timestamp()-interval '1 minute' where id=original_session;
 if not exists(select 1 from jsonb_array_elements(public.pos118_list_orphaned_unpaid_with_food_v1(s)) x
  where x->>'order_id'=oid::text and (x->>'direct_food')::boolean)
 then raise exception 'Direct orphan marker missing'; end if;
 -- Active print claim is not safely cancellable, even with verbal confirmation.
 update print_jobs set status='printing',claimed_by_agent_id=agent,claimed_at=now(),claim_expires_at=now()+interval '30 seconds',agent_attempt_id=attempt where id=jid;
 insert into print_job_attempts(tenant_id,branch_id,print_job_id,agent_id,agent_attempt_id,attempt_no,status)
 values(t,b,jid,agent,attempt,1,'claimed');
 select quantity_on_hand into after_stock from ingredients where id=ing;
 begin
  perform public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Synthetic orphan',true,true,'529104');
  raise exception 'In-flight claim accepted';
 exception when others then if sqlerrm<>'POS118_DIRECT_CANCEL_PRINT_IN_FLIGHT' then raise; end if; end;
 -- Failed/expired physical result is uncertain: require real kitchen stop,
 -- then preserve the existing attempt, do not enqueue any second slip.
 update print_job_attempts set status='expired',completed_at=now() where print_job_id=jid;
 update print_jobs set status='failed',retry_count=1,claim_expires_at=null,agent_attempt_id=null,
  claimed_by_agent_id=null,claimed_at=null,failed_at=now() where id=jid;
 begin
  perform public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Synthetic orphan',true,false,'529104');
  raise exception 'Unconfirmed kitchen stop accepted';
 exception when others then if sqlerrm<>'POS118_DIRECT_CANCEL_KITCHEN_STOP_REQUIRED' then raise; end if; end;
 if (select quantity_on_hand from ingredients where id=ing)<>after_stock or (select status from orders where id=oid)<>'queued'
 then raise exception 'Unknown print rejection changed stock or order'; end if;
 r:=public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Synthetic orphan',true,true,'529104');
 if r->>'disposition'<>'manual_kitchen_stop' or (select status from orders where id=oid)<>'cancelled'
 or (select pos_session_id from orders where id=oid)<>original_session
 or (select quantity_on_hand from ingredients where id=ing)<>before_stock
 or (select count(*) from print_jobs where order_id=oid)<>1
 or (select status from print_job_attempts where print_job_id=jid)<>'expired'
 or not exists(select 1 from app.pos118_direct_food_cancel_audit_v1 where order_id=oid
    and manager_session_id=s and original_session_id=original_session and kitchen_stopped_confirmed)
 then raise exception 'Manual kitchen stop recovery not reconciled'; end if;
 -- Successful transport ACK is not proof of cooking/physical paper.
 r:=public.pos118_create_direct_food_order_v1(s,gen_random_uuid(),'takeaway',null,mixed,0,26300);
 oid:=(r->>'order_id')::uuid; jid:=(r->>'print_job_id')::uuid; req:=gen_random_uuid();
 update print_jobs set status='printed',printed_at=now(),claimed_by_agent_id=agent,claimed_at=now(),agent_attempt_id=attempt where id=jid;
 begin
  perform public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Synthetic printed',true,false,'529104');
  raise exception 'Printed job cancellation without kitchen stop accepted';
 exception when others then if sqlerrm<>'POS118_DIRECT_CANCEL_KITCHEN_STOP_REQUIRED' then raise; end if; end;
 r:=public.pos118_cancel_direct_food_order_v1(s,oid,req,26300,'Synthetic printed',true,true,'529104');
 if r->>'disposition'<>'manual_kitchen_stop' or (select status from print_jobs where id=jid)<>'printed'
 then raise exception 'Original print ACK not preserved'; end if;
 -- Paid orders must use a separately reviewed refund path.
 r:=public.pos118_create_direct_food_order_v1(s,gen_random_uuid(),'takeaway',null,mixed,0,26300);
 oid:=(r->>'order_id')::uuid;
 perform public.pos118_cash_pay_v1(s,oid,gen_random_uuid(),26300,26300);
 begin
  perform public.pos118_cancel_direct_food_order_v1(s,oid,gen_random_uuid(),26300,'Synthetic paid',true,true,'529104');
  raise exception 'Paid cancellation accepted';
 exception when others then if sqlerrm<>'POS118_DIRECT_CANCEL_UNPAID_REQUIRED' then raise; end if; end;
end $$;
rollback;
select 'POS118 direct food safe suppression, manual kitchen stop, orphan recovery, PIN, refund boundary and replay fence PASS' as result;
