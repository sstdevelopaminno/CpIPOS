-- Disposable PG17 shapes used only to test fail-closed manual tender checks.
create table public.pos_payment_provider_settings(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,is_active boolean);
create table public.pos_payment_intents(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid);
create table public.transfer_payment_verifications(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,order_id uuid);
grant select,insert,update,delete on public.pos_payment_provider_settings,public.pos_payment_intents,public.transfer_payment_verifications to service_role;
\ir ../../ops/pos118-manual-transfer-schema-candidate.sql
do $$ begin
 if has_function_privilege('authenticated','public.pos118_confirm_manual_transfer_v1(uuid,uuid,uuid,bigint,bigint,text,boolean)','EXECUTE')
 or has_function_privilege('anon','public.pos118_confirm_manual_transfer_v1(uuid,uuid,uuid,bigint,bigint,text,boolean)','EXECUTE')
 or has_table_privilege('authenticated','app.pos118_manual_transfer_confirmations_v1','SELECT,INSERT')
 or has_table_privilege('service_role','app.pos118_manual_transfer_confirmations_v1','UPDATE,DELETE')
 then raise exception 'POS118 manual transfer ACL bypass'; end if;
end $$;
begin;
set local role service_role;
do $$
declare orig uuid:='00000000-0000-0000-0000-000000000004'; t uuid:='81c69db0-930a-4312-9319-80fcf61b4449';
 b uuid:='98845064-c288-42ad-bf7c-80185e40c90b'; tbl uuid:='00000000-0000-0000-0000-000000000040';
 profile uuid:='684da171-58d4-40b8-a298-74bc14676693'; dev uuid:='9deffcdf-a4a6-4f9d-b2aa-6a335a4ec5dc';
 assignment uuid:='3e7639be-c3c5-4651-a471-3b661f31e02f'; req uuid:=gen_random_uuid();
 sh uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); actor uuid:='00000000-0000-0000-0000-000000000003';
 mixed jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000032","price_kind":"regular","quantity":2,"policy_revision":5,"selection":{"choices":[{"ingredient_id":"00000000-0000-0000-0000-000000000012","quantity":1},{"ingredient_id":"00000000-0000-0000-0000-000000000007","quantity":2}],"expected_unit_satang":9400}},{"product_id":"00000000-0000-0000-0000-000000000033","price_kind":"regular","quantity":3,"policy_revision":0,"selection":{"choices":[],"expected_unit_satang":2500}}]';
 r jsonb; oid uuid; jid uuid; oid2 uuid; oid3 uuid; unconfirmed uuid; snap jsonb; legacy uuid:=gen_random_uuid(); old_shift uuid;
begin
 update public.ingredients set quantity_on_hand=100 where tenant_id=t and branch_id=b;
 insert into shifts(id,tenant_id,branch_id,status,device_code,opening_cash) values(sh,t,b,'open','POS-118',100);
 insert into pos_sessions(id,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,shift_id)
 select s,tenant_id,branch_id,user_id,role,device_id,device_code,status,expires_at,revoked_at,sh from pos_sessions where id=orig;
 insert into public.printer_profiles values(profile,t,b,'receipt','BLUETOOTH_BRIDGE',80,true);
 insert into public.printer_devices values(dev,t,b,profile,'POS-118',true,'online','bluetooth',80);
 insert into public.printer_device_assignments values(assignment,t,b,dev,'kitchen','',true,1);
 unconfirmed:=(public.pos118_create_order_v1(s,gen_random_uuid(),'takeaway',null,mixed,0,26300)->>'order_id')::uuid;
 begin
  perform public.pos118_confirm_manual_transfer_v1(s,unconfirmed,req,26300,26300,'SYNREF001',true);
  raise exception 'Transfer before food confirmation accepted';
 exception when others then if sqlerrm<>'POS118_TRANSFER_FOOD_CONFIRMATION_REQUIRED' then raise; end if; end;
 begin
  perform public.pos118_direct_cash_pay_v1(s,unconfirmed,req,26300,26300);
  raise exception 'Direct cash allowed unconfirmed order';
 exception when others then if sqlerrm<>'POS118_DIRECT_FOOD_CONFIRMATION_REQUIRED' then raise; end if; end;
 perform public.pos118_unpaid_void_v1(s,unconfirmed);
 r:=public.pos118_create_direct_food_order_v1(s,gen_random_uuid(),'dine_in',tbl,mixed,0,26300);
 oid:=(r->>'order_id')::uuid; jid:=(r->>'print_job_id')::uuid;
 begin
  perform public.pos118_confirm_manual_transfer_v1(gen_random_uuid(),oid,req,26300,26300,'SYNREF001',true);
  raise exception 'Foreign session transfer accepted';
 exception when others then if sqlerrm<>'POS118_TRANSFER_SCOPE_DENIED' then raise; end if; end;
 begin
  perform public.pos118_confirm_manual_transfer_v1(s,oid,req,26300,26300,'SYNREF001',false);
  raise exception 'Transfer without actual receipt confirmation accepted';
 exception when others then if sqlerrm<>'POS118_TRANSFER_INVALID' then raise; end if; end;
 begin
  perform public.pos118_confirm_manual_transfer_v1(s,oid,req,26300,26299,'SYNREF001',true);
  raise exception 'Partial transfer accepted';
 exception when others then if sqlerrm<>'POS118_TRANSFER_INVALID' then raise; end if; end;
 begin
  perform public.pos118_confirm_manual_transfer_v1(s,oid,req,26300,26300,'!',true);
  raise exception 'Invalid reference accepted';
 exception when others then if sqlerrm<>'POS118_TRANSFER_REFERENCE_REQUIRED' then raise; end if; end;
 insert into pos_payment_provider_settings(tenant_id,branch_id,is_active) values(t,b,true);
 begin
  perform public.pos118_confirm_manual_transfer_v1(s,oid,req,26300,26300,'SYNREF001',true);
  raise exception 'Active provider override accepted';
 exception when others then if sqlerrm<>'POS118_TRANSFER_PROVIDER_RECONCILIATION_REQUIRED' then raise; end if; end;
 delete from pos_payment_provider_settings where tenant_id=t and branch_id=b;
 insert into pos_payment_intents(tenant_id,branch_id,order_id) values(t,b,oid);
 begin
  perform public.pos118_confirm_manual_transfer_v1(s,oid,req,26300,26300,'SYNREF001',true);
  raise exception 'Provider intent override accepted';
 exception when others then if sqlerrm<>'POS118_TRANSFER_PROVIDER_RECONCILIATION_REQUIRED' then raise; end if; end;
 delete from pos_payment_intents where order_id=oid;
 insert into transfer_payment_verifications(tenant_id,branch_id,order_id) values(t,b,oid);
 begin
  perform public.pos118_confirm_manual_transfer_v1(s,oid,req,26300,26300,'SYNREF001',true);
  raise exception 'Verification override accepted';
 exception when others then if sqlerrm<>'POS118_TRANSFER_PROVIDER_RECONCILIATION_REQUIRED' then raise; end if; end;
 delete from transfer_payment_verifications where order_id=oid;
 begin
  perform * from app.complete_pos_payment_tx(t,b,oid,actor,'[{"method":"bank_transfer","amount":263,"reference_no":"SYNREF001"}]','legacy-unpermitted');
  raise exception 'Legacy manual transfer bypass accepted';
 exception when others then if sqlerrm<>'POS118_PAYMENT_PERMIT_REQUIRED' then raise; end if; end;
 if exists(select 1 from payments where order_id=oid) or exists(select 1 from app.pos118_manual_transfer_confirmations_v1)
 or (select status from orders where id=oid)<>'queued' then raise exception 'Rejected transfer changed financial state'; end if;
 r:=public.pos118_confirm_manual_transfer_v1(s,oid,req,26300,26300,'syn-ref 001',true);
 if r->>'status'<>'completed' or (r->>'duplicate_request')::boolean or r->'receipt'->>'method'<>'bank_transfer'
 or r->'receipt'->>'reference_no'<>'SYNREF001' or (r->'receipt'->>'cash_received_satang')::bigint<>0
 or not exists(select 1 from payments where order_id=oid and method='bank_transfer' and amount=263 and status='paid' and reference_no='SYNREF001')
 or not exists(select 1 from app.pos118_manual_transfer_confirmations_v1 where order_id=oid and actor_id=actor and confirmed_received)
 or (select status from dining_tables where id=tbl)<>'available' or (select status from print_jobs where id=jid)<>'pending'
 then raise exception 'Manual transfer failed settlement, receipt, table or print invariants'; end if;
 r:=public.pos118_confirm_manual_transfer_v1(s,oid,req,26300,26300,'SYNREF001',true);
 if not (r->>'duplicate_request')::boolean or (select count(*) from payments where order_id=oid)<>1
 then raise exception 'Manual transfer replay duplicated settlement'; end if;
 begin
  perform public.pos118_confirm_manual_transfer_v1(s,oid,req,26300,26300,'SYNREF002',true);
  raise exception 'Changed transfer reference replay accepted';
 exception when others then if sqlerrm<>'POS118_TRANSFER_RETRY_CONFLICT' then raise; end if; end;
 begin
  perform public.pos118_cash_pay_v1(s,oid,gen_random_uuid(),26300,26300);
  raise exception 'Transfer settled again as cash';
 exception when others then if sqlerrm<>'POS118_PAYMENT_RETRY_CONFLICT' then raise; end if; end;
 begin
  perform app.pos118_paid_receipt_v1(oid);
  raise exception 'Transfer treated as cash receipt/refund';
 exception when others then if sqlerrm<>'POS118_RECEIPT_RECONCILIATION_FAILED' then raise; end if; end;
 r:=public.pos118_create_direct_food_order_v1(s,gen_random_uuid(),'takeaway',null,mixed,0,26300);
 oid2:=(r->>'order_id')::uuid;
 begin
  perform public.pos118_confirm_manual_transfer_v1(s,oid2,gen_random_uuid(),26300,26300,'SYNREF001',true);
  raise exception 'Same bank reference accepted twice';
 exception when others then if sqlerrm<>'POS118_TRANSFER_REFERENCE_USED' then raise; end if; end;
 -- Existing scoped legacy transfer reference must not be reused either.
 select shift_id into old_shift from pos_sessions where id=orig;
 insert into orders(id,tenant_id,branch_id,shift_id,order_no,order_type,channel,subtotal,total_amount,grand_total,created_by,status)
 values(legacy,t,b,old_shift,'synthetic-existing-transfer-reference','takeaway','walk_home',25,25,25,actor,'completed');
 insert into payments(tenant_id,branch_id,order_id,method,amount,status,reference_no,request_group_id)
 values(t,b,legacy,'bank_transfer',25,'paid','legacy-ref 01','synthetic-legacy-ref');
 begin
  perform public.pos118_confirm_manual_transfer_v1(s,oid2,gen_random_uuid(),26300,26300,'LEGACYREF01',true);
  raise exception 'Existing branch transfer reference reused';
 exception when others then if sqlerrm<>'POS118_TRANSFER_REFERENCE_USED' then raise; end if; end;
 if exists(select 1 from app.pos118_manual_transfer_confirmations_v1 where order_id=oid2)
 or exists(select 1 from payments where order_id=oid2) then raise exception 'Rejected reference left settlement'; end if;
 r:=public.pos118_confirm_manual_transfer_v1(s,oid2,gen_random_uuid(),26300,26300,'CORRECTREF02',true);
 if (r->>'duplicate_request')::boolean or not exists(select 1 from payments where order_id=oid2 and reference_no='CORRECTREF02')
 then raise exception 'Corrected reference failed on same unpaid bill'; end if;
 oid3:=(public.pos118_create_direct_food_order_v1(s,gen_random_uuid(),'takeaway',null,mixed,0,26300)->>'order_id')::uuid;
 perform public.pos118_cash_pay_for_order_v1(s,oid3,gen_random_uuid(),26300,30000);
 snap:=public.pos118_shift_close_preview_v1(s);
 if (snap->>'gross_sales_satang')::bigint<>78900 or (snap->>'gross_cash_satang')::bigint<>26300
 or (snap->>'gross_transfer_satang')::bigint<>52600 or (snap->>'expected_cash_satang')::bigint<>36300
 or (snap->>'cancelled_order_count')::bigint<>1 then raise exception 'Manual transfer shift totals mismatch %',snap; end if;
 update shifts set status='closed',closing_cash=363,actual_cash=363,expected_cash=363,closed_by=actor,closed_at=now(),
 metadata=jsonb_build_object('pos_session_id',s,'pos118_close_snapshot_v1',snap) where id=sh;
 if (select metadata->'pos118_close_snapshot_v1' from shifts where id=sh) is distinct from snap
 or (select expected_cash from shifts where id=sh)<>363 then raise exception 'Manual transfer close persistence mismatch'; end if;
 if exists(select 1 from app.pos118_lifecycle_permits_v1) then raise exception 'Transfer permit leaked'; end if;
end $$;
rollback;
select 'POS118 manual transfer exact amount/reference, provider fence, immediate tender, receipt and shift cash/transfer reconciliation PASS' as result;
