\set ON_ERROR_STOP on
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
-- Minimal live-column projection only; no schema or data changes survive rollback.
alter table public.shifts add column device_code text;
create table public.branch_devices(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,device_code text not null,status text not null,is_active boolean not null,is_locked boolean not null);
create table public.pos_sessions(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,user_id uuid not null,role text not null,device_id uuid,device_code text,shift_id uuid,status text not null,expires_at timestamptz not null,revoked_at timestamptz);
create table public.pos_user_device_scopes(tenant_id uuid not null,branch_id uuid not null,user_id uuid not null,scope_mode text not null,device_id uuid);
create table public.tenant_subscription_runtime(tenant_id uuid primary key,access_locked boolean not null,expires_at timestamptz,lock_reason text);
grant select on public.branch_devices,public.pos_sessions,public.pos_user_device_scopes,public.tenant_subscription_runtime to service_role;
\ir ../rw-checkout-production-readiness-candidate.sql
insert into public.branch_devices values('00000000-0000-0000-0000-000000000990','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','FIXTURE-POS','active',true,false);
insert into public.shifts(id,tenant_id,branch_id,status,device_code) values('00000000-0000-0000-0000-000000000991','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open','FIXTURE-POS');
insert into public.pos_sessions values('00000000-0000-0000-0000-000000000992','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','owner','00000000-0000-0000-0000-000000000990','FIXTURE-POS','00000000-0000-0000-0000-000000000991','active',now()+interval '1 hour',null);
insert into public.pos_user_device_scopes values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','single_device','00000000-0000-0000-0000-000000000990');
insert into public.tenant_subscription_runtime values('00000000-0000-0000-0000-000000000001',false,now()+interval '1 hour',null);
-- Ensure registry fixture starts unenrolled without touching any live record.
delete from public.rw_live_branch_release where tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011';

\ir ../rw-checkout-foundation-candidate.sql
alter table public.orders add column pos_session_id uuid,add column device_code text,add column cashier_user_id uuid;
alter table public.payments add column pos_session_id uuid,add column shift_id uuid;
\ir ../rw-checkout-writer-candidate.sql
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','SYNTHETIC writer');
insert into public.rw_checkout_release(tenant_id,branch_id,approval_ref,approved_by) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','SYNTHETIC writer','00000000-0000-0000-0000-000000000031');
update public.products set price=5,metadata='{"rw_carton_pieces":6,"rw_wholesale_price":4,"rw_wholesale_min_pieces":6}',updated_at='2026-12-03T05:00:00Z' where id='00000000-0000-0000-0000-000000000041';
update public.ingredients set quantity_on_hand=18,avg_unit_cost=2 where id='00000000-0000-0000-0000-000000000051';
insert into public.rw_canonical_test_fiscal_policy values('00000000-0000-0000-0000-0000000009a1','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',1,'inclusive',700,2000);
\ir ../rw-provider-evidence-candidate.sql
insert into public.rw_provider_test_intents values
('00000000-0000-0000-0000-0000000009a2','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-0000000009a3','fixture-merchant','RW-FIXTURE-1',1000,'THB',now()-interval '5 minutes',now()+interval '1 hour'),
('00000000-0000-0000-0000-0000000009b1','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-0000000009b2','fixture-merchant','RW-FIXTURE-2',1000,'THB',now()-interval '5 minutes',now()+interval '1 hour'),
('00000000-0000-0000-0000-0000000009b3','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-0000000009b4','fixture-merchant','RW-FIXTURE-3',1000,'THB',now()-interval '5 minutes',now()-interval '1 minute');
insert into public.rw_provider_test_confirmations values
('00000000-0000-0000-0000-0000000009a2','fixture-merchant','RW-FIXTURE-1','fixture-bank-reference',1000,'THB','paid','independent_inquiry_fixture',now()-interval '2 minutes',now()),
('00000000-0000-0000-0000-0000000009b1','fixture-merchant','RW-FIXTURE-2','fixture-bank-reference',1000,'THB','paid','independent_inquiry_fixture',now()-interval '2 minutes',now()),
('00000000-0000-0000-0000-0000000009b3','fixture-merchant','RW-FIXTURE-3','fixture-expired-reference',1000,'THB','paid','independent_inquiry_fixture',now()-interval '2 minutes',now());
do $provider$ declare i uuid:='00000000-0000-0000-0000-0000000009a2';c record;r jsonb;
begin
 if has_function_privilege('service_role','public.rw_provider_evidence_candidate(uuid)','execute') or has_function_privilege('authenticated','public.rw_provider_evidence_candidate(uuid)','execute') or has_table_privilege('service_role','public.rw_provider_test_confirmations','insert') then raise exception 'RW_PROVIDER_ACL_FAILED';end if;
 for c in select * from (values
 ('source=''callback_only''','RW_PROVIDER_CONFIRMATION_REQUIRED'),
 ('source=''ocr''','RW_PROVIDER_CONFIRMATION_REQUIRED'),
 ('source=''manual''','RW_PROVIDER_CONFIRMATION_REQUIRED'),
 ('source=''qr_display''','RW_PROVIDER_CONFIRMATION_REQUIRED'),
 ('status=''pending''','RW_PROVIDER_CONFIRMATION_REQUIRED'),
 ('merchant_id=''wrong''','RW_PROVIDER_CONFIRMATION_MISMATCH'),
 ('provider_order_id=''wrong''','RW_PROVIDER_CONFIRMATION_MISMATCH'),
 ('amount_minor=999','RW_PROVIDER_CONFIRMATION_MISMATCH'),
 ('currency=''USD''','RW_PROVIDER_CONFIRMATION_MISMATCH'),
 ('provider_reference=''''','RW_PROVIDER_CONFIRMATION_MISMATCH'),
 ('paid_at=now()-interval ''1 hour''','RW_PROVIDER_CONFIRMATION_MISMATCH'),
 ('observed_at=now()+interval ''1 hour''','RW_PROVIDER_CONFIRMATION_MISMATCH')
 ) v(change,expected) loop
 begin execute 'update public.rw_provider_test_confirmations set '||c.change||' where intent_id=$1' using i;
 perform public.rw_provider_evidence_candidate(i);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>c.expected then raise exception 'RW_PROVIDER_NEGATIVE_FAILED: %, %',c.change,sqlerrm;end if;end;
 end loop;
 begin perform public.rw_provider_evidence_candidate('00000000-0000-0000-0000-0000000009b3');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROVIDER_RECOVERY_REQUIRED' then raise;end if;end;
 r:=public.rw_provider_evidence_candidate(i);
 if not(r @> '{"duplicate":false,"synthetic":true,"expired":false}') then raise exception 'RW_PROVIDER_NEW_FAILED';end if;
 if public.rw_provider_evidence_candidate(i)->>'duplicate'<>'true' then raise exception 'RW_PROVIDER_REPLAY_FAILED';end if;
 begin perform public.rw_provider_evidence_candidate('00000000-0000-0000-0000-0000000009b1');raise exception 'EXPECTED_FAILURE';exception when unique_violation then null;end;
 if (select count(*) from public.rw_canonical_test_transfer_evidence where id in(i,'00000000-0000-0000-0000-0000000009b1','00000000-0000-0000-0000-0000000009b3'))<>1 then raise exception 'RW_PROVIDER_EVIDENCE_COUNT';end if;
end $provider$;
insert into public.rw_writer_test_permits values
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-0000000009a3','00000000-0000-0000-0000-000000000992','{"display_name":"Fixture Shop","branch_name":"Fixture Branch","operator":"Fixture Cashier","address":"Fixture seller address","tax_id":"1000000000019","branch_no":"00000"}','{"display_name":"Fixture Buyer","address":"Fixture buyer address","tax_id":"1000000000019","branch_no":"00000"}','[{"id":"00000000-0000-0000-0000-000000000041","name":"Fixture carton"}]'),
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-0000000009a4','00000000-0000-0000-0000-000000000992','{"display_name":"Fixture Shop"}',null,'[{"id":"00000000-0000-0000-0000-000000000999","name":"Wrong item"}]');
set local role service_role;
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';s uuid:='00000000-0000-0000-0000-000000000992';req uuid:='00000000-0000-0000-0000-0000000009a3';r jsonb;oid uuid;
 lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton","revision":"2026-12-03T05:00:00Z"}]';
 fiscal jsonb:='{"policy_id":"00000000-0000-0000-0000-0000000009a1","revision":1,"bill_discount":{"kind":"percent","bps":1000},"line_discounts":{}}';
 tender jsonb:='{"cash_minor":1160,"transfer_minor":1000,"cash_received_minor":2000,"evidence_id":"00000000-0000-0000-0000-0000000009a2"}';
begin
 if has_function_privilege('authenticated','public.rw_checkout_writer_candidate(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,jsonb,text,jsonb)','execute') or has_table_privilege('service_role','public.rw_writer_test_permits','insert') or has_table_privilege('service_role','public.rw_checkout_release','update') then raise exception 'RW_WRITER_ACL_FAILED';end if;
 begin perform public.rw_checkout_writer_candidate(t,b,a,s,'00000000-0000-0000-0000-0000000009a5',lines,2160,tender,'wholesale',fiscal);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_WRITER_FIXTURE_PERMIT_REQUIRED' then raise;end if;end;
 begin perform public.rw_checkout_writer_candidate(t,b,a,s,req,lines,2160,jsonb_set(tender,'{cash_minor}','1159'),'wholesale',fiscal);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PAYMENT_TOTAL_MISMATCH' then raise;end if;end;
 -- Failure after canonical payment proves whole writer transaction rolls back.
 begin perform public.rw_checkout_writer_candidate(t,b,a,s,'00000000-0000-0000-0000-0000000009a4',lines,2160,'{"cash_minor":2160,"transfer_minor":0,"cash_received_minor":2160,"evidence_id":null}','wholesale',fiscal);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_WRITER_IDENTITY_INVALID' then raise;end if;end;
 if exists(select 1 from public.orders where request_id in('rw-test:'||req::text,'rw-test:00000000-0000-0000-0000-0000000009a4'))
 or exists(select 1 from public.rw_checkout_quotes) or exists(select 1 from public.rw_canonical_test_quotes where request_key in('rw-test:'||req::text,'rw-test:00000000-0000-0000-0000-0000000009a4'))
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>18 then raise exception 'RW_WRITER_ROLLBACK_FAILED';end if;
 r:=public.rw_checkout_writer_candidate(t,b,a,s,req,lines,2160,tender,'wholesale',fiscal);oid:=(r->>'order_id')::uuid;
 if not(r @> '{"paid_minor":2160,"change_minor":840,"duplicate":false,"foundation_persisted":true,"production_release_authorized":false}') then raise exception 'RW_WRITER_RESULT_FAILED';end if;
 if public.rw_checkout_writer_candidate(t,b,a,s,req,lines,2160,tender,'wholesale',fiscal)->>'duplicate'<>'true' then raise exception 'RW_WRITER_REPLAY_FAILED';end if;
 begin perform public.rw_checkout_writer_candidate(t,b,a,s,req,lines,2160,jsonb_set(tender,'{cash_received_minor}','2100'),'wholesale',fiscal);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_WRITER_REQUEST_CONFLICT' then raise;end if;end;
 if (select count(*) from public.rw_checkout_quotes where order_id=oid and net_minor=2019 and vat_minor=141 and payable_minor=2160)<>1
 or (select count(*) from public.rw_checkout_quote_lines where request_id=req and base_quantity=6 and unit_minor=400 and cogs_minor=1200)<>1
 or (select count(*) from public.rw_checkout_tenders where request_id=req and change_minor=840)<>1
 or (select count(*) from public.rw_checkout_transfer_uses where request_id=req and amount_minor=1000)<>1
 or (select count(*) from public.rw_checkout_document_identity where request_id=req)<>1
 or (select count(*) from public.payments where order_id=oid and pos_session_id=s)<>2
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>12 then raise exception 'RW_WRITER_PERSISTENCE_FAILED';end if;
end $test$;
reset role;
do $negative$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';s uuid:='00000000-0000-0000-0000-000000000992';req uuid:='00000000-0000-0000-0000-0000000009a3';
 lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton","revision":"2026-12-03T05:00:00Z"}]';fiscal jsonb:='{"policy_id":"00000000-0000-0000-0000-0000000009a1","revision":1,"bill_discount":{"kind":"percent","bps":1000},"line_discounts":{}}';tender jsonb:='{"cash_minor":1160,"transfer_minor":1000,"cash_received_minor":2000,"evidence_id":"00000000-0000-0000-0000-0000000009a2"}';
begin
 begin update public.rw_checkout_quote_lines set cogs_minor=1201 where request_id=req;
 perform public.rw_checkout_writer_candidate(t,b,a,s,req,lines,2160,tender,'wholesale',fiscal);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_WRITER_LINE_RECONCILIATION_FAILED' then raise;end if;end;
 begin update public.pos_sessions set revoked_at=now() where id=s;
 perform public.rw_checkout_writer_candidate(t,b,a,s,req,lines,2160,tender,'wholesale',fiscal);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_SESSION_INVALID' then raise;end if;end;
end $negative$;
\ir rw-foundation-document-finance-assertions.sql
-- Decimal price regression after the earlier split/document assertions.
update public.products set price=6.25,metadata='{"rw_carton_pieces":6,"rw_wholesale_price":5.25,"rw_wholesale_min_pieces":6}',updated_at='2026-12-03T06:00:00Z' where id='00000000-0000-0000-0000-000000000041';
insert into public.rw_writer_test_permits values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-0000000009c1','00000000-0000-0000-0000-000000000992','{"display_name":"Fixture Shop","branch_name":"Fixture Branch","operator":"Fixture Cashier","address":"Fixture address"}',null,'[{"id":"00000000-0000-0000-0000-000000000041","name":"Decimal carton"}]');
set local role service_role;
do $decimal$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';acc uuid:='00000000-0000-0000-0000-000000000032';s uuid:='00000000-0000-0000-0000-000000000992';req uuid:='00000000-0000-0000-0000-0000000009c1';r jsonb;j jsonb;
 lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton","revision":"2026-12-03T06:00:00Z"}]';
 fiscal jsonb:='{"policy_id":"00000000-0000-0000-0000-0000000009a1","revision":1,"bill_discount":{"kind":"percent","bps":1000},"line_discounts":{}}';
 tender jsonb:='{"cash_minor":2835,"transfer_minor":0,"cash_received_minor":3000,"evidence_id":null}';
begin
 r:=public.rw_checkout_writer_candidate(t,b,a,s,req,lines,2835,tender,'wholesale',fiscal);
 if not(r @> '{"paid_minor":2835,"change_minor":165,"duplicate":false}') then raise exception 'RW_DECIMAL_WRITER_FAILED';end if;
 if public.rw_checkout_writer_candidate(t,b,a,s,req,lines,2835,tender,'wholesale',fiscal)->>'duplicate'<>'true' then raise exception 'RW_DECIMAL_REPLAY_FAILED';end if;
 if not(public.rw_foundation_document_candidate(t,b,a,req) @> '{"paidMinor":2835,"fiscal":{"subtotalMinor":3150,"discountMinor":315,"netBeforeTaxMinor":2650,"vatMinor":185},"cogsMinor":1200}') then raise exception 'RW_DECIMAL_DOCUMENT_FAILED';end if;
 j:=public.rw_sales_journal_proposal_candidate(t,b,acc,req);
 if not(j @> '{"debitTotalMinor":4035,"creditTotalMinor":4035,"posted":false}') then raise exception 'RW_DECIMAL_JOURNAL_FAILED';end if;
end $decimal$;
reset role;
select 'RW DECIMAL PRICE WRITER DOCUMENT JOURNAL PASSED';
\ir rw-sales-post-print-assertions.sql
\ir rw-checkout-archive-restore-assertions.sql

rollback;
select 'RW FOUNDATION CANONICAL WRITER / ATOMIC REPLAY PASSED';
