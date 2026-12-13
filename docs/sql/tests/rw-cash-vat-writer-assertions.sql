\set ON_ERROR_STOP on
\if :{?rw_fiscal_race_seed}
\else
\set rw_fiscal_race_seed false
\endif
begin;
select set_config('rw.fixture_fiscal_race_seed', :'rw_fiscal_race_seed', true);
\ir ../rw-cash-vat-writer-fixture.sql
\ir ../../../supabase/migrations/20260825072057_pos_tax_invoice_registry_v1.sql
\ir ../rw-cash-credit-note-review-fixture.sql
\ir ../release/rw-native-vat-evidence-rehearsal.sql
\ir ../release/rw-fiscal-issuance-dormant-rehearsal.sql
\ir ../release/rw-refund-original-ledger.sql
\ir ../release/rw-refund-stock-execution.sql
\ir ../release/rw-refund-physical-evidence.sql
\ir ../rw-vat-ledger-refund-fixture.sql
\ir ../rw-fiscal-period-reconciliation-fixture.sql
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';s uuid:='00000000-0000-0000-0000-000000000992';req uuid:='00000000-0000-0000-0000-0000000009ea';tax uuid:='00000000-0000-0000-0000-0000000009a1';rev text:='2026-12-04T06:00:00Z';lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","unit":"carton","quantity":1,"revision":"2026-12-03T06:00:00Z"}]';x jsonb;v_order uuid;invoice uuid:='00000000-0000-0000-0000-0000000009eb';recipient uuid:='00000000-0000-0000-0000-0000000009ec';draft uuid:='00000000-0000-0000-0000-0000000009ed'; accountant uuid:='00000000-0000-0000-0000-000000000032'; vatacct uuid:='00000000-0000-0000-0000-0000000009f5'; salej uuid:='00000000-0000-0000-0000-0000000009f6'; refundj uuid:='00000000-0000-0000-0000-0000000009f7'; refundid uuid:='00000000-0000-0000-0000-0000000009f8'; cn uuid:='00000000-0000-0000-0000-0000000009f9'; h text;wrong_source uuid;authsid uuid:='00000000-0000-0000-0000-000000000b51';approval uuid;
begin
 update public.tenant_tax_settings set is_enabled=true,settings='{"lines":[{"is_active":true,"label":"VAT","mode":"add_to_bill","rate_pct":7}]}',updated_at=rev::timestamptz where id=tax;
 perform public.rw_cash_register_intent_v1(t,b,a,s,req,lines,3371,3500,'wholesale',tax,rev);
 begin perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_QUOTE_CONFLICT' then raise;end if;end;
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>6 or exists(select 1 from public.rw_checkout_quotes where request_id=req) then raise exception 'RW_VAT_ROLLBACK';end if;
 x:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,3371,3500,'wholesale',tax,rev);v_order:=(x->>'orderId')::uuid;
 if not(x @> '{"paidMinor":3371,"changeMinor":129,"duplicate":false}') or not exists(select 1 from public.orders where id=v_order and subtotal=31.50 and tax_total=2.21 and grand_total=33.71 and paid_total=33.71 and status='completed') or (select count(*) from public.payments where order_id=v_order and amount=33.71)<>1 then raise exception 'RW_VAT_WRITER';end if;
 if public.rw_cash_reconcile_atomic_v1(t,b,a,s,req)->>'status'<>'snapshot_paid' then raise exception 'RW_VAT_RECONCILE';end if;
 update public.tenant_tax_settings set is_enabled=false,updated_at=clock_timestamp() where id=tax;
 if not(public.rw_checkout_cash_v1(t,b,a,s,req,lines,3371,3500,'wholesale',tax,rev) @> '{"duplicate":true}') then raise exception 'RW_VAT_HISTORICAL_REPLAY';end if;
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>0 then raise exception 'RW_VAT_STOCK';end if;
 if not(app.rw_fixture_fiscal_v1('[{"id":"a","gross":5},{"id":"b","gross":5}]',700,tax,rev) @> '{"vatMinor":1,"grandTotalMinor":11,"lines":[{"id":"a","vatMinor":1},{"id":"b","vatMinor":0}]}') then raise exception 'RW_VAT_ALLOCATION';end if;
 perform public.rw_cash_ack_paid_v1(t,b,a,s,req,v_order,3371,3500,129);
 perform public.rw_cash_request_reversal_v1(t,b,a,s,req,v_order,'Synthetic full VAT return review');
 begin perform public.rw_prepare_credit_note_fixture_v1(t,b,a,s,req,invoice,draft);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CREDIT_NOTE_INVOICE_REQUIRED' then raise;end if;end;
 insert into public.pos_tax_recipients(id,tenant_id,branch_id,entity_type,display_name,tax_id,address_line,subdistrict,district,province,postal_code) values(recipient,t,b,'company','Synthetic recipient','SYNTHETIC','Fixture only','Fixture','Fixture','Fixture','00000');
 insert into public.pos_tax_invoices(id,tenant_id,branch_id,recipient_id,order_id,invoice_no,subtotal_before_vat,vat_rate_pct,vat_amount,total_amount,recipient_snapshot,receipt_snapshot,issued_by) values(invoice,t,b,recipient,v_order,'SYNTHETIC-INV-ONLY',31.50,7,2.21,33.71,'{"name":"Synthetic recipient"}','{"source":"fixture"}',a);
 x:=public.rw_prepare_credit_note_fixture_v1(t,b,a,s,req,invoice,draft);
 if not(x @> '{"status":"credit_note_review_required","proposedNetReductionMinor":3150,"proposedVatReductionMinor":221,"proposedRefundMinor":3371,"issued":false,"refundRecorded":false,"duplicate":false}') then raise exception 'RW_CREDIT_NOTE_DRAFT';end if;
 if not(public.rw_prepare_credit_note_fixture_v1(t,b,a,s,req,invoice,draft) @> '{"duplicate":true}') then raise exception 'RW_CREDIT_NOTE_REPLAY';end if;
 if (select count(*) from public.rw_credit_note_review_fixture_v1 where request_id=req)<>1 or (select count(*) from public.payments where order_id=v_order and status='paid' and amount=33.71)<>1 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>0 then raise exception 'RW_CREDIT_NOTE_SIDE_EFFECT';end if;
 -- Existing explicit mapping from prior compensation fixture; add VAT liability.
 insert into public.finance_accounting_chart(id,tenant_id,account_code,account_name,account_type,created_by) values(vatacct,t,'FIX-RW-VAT','Synthetic output VAT','liability',accountant);
 insert into public.finance_accounting_periods(tenant_id,branch_id,period_month) values(t,b,date_trunc('month',(clock_timestamp() at time zone 'Asia/Bangkok')::date)::date) on conflict do nothing;
 h:=x->>'snapshotHash';
 -- A forged native source marker without scoped evidence cannot post.
 begin
  insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by,approved_by,approved_at)
  values(t,b,'sales_invoice','FORGED-FIXTURE','Synthetic',(clock_timestamp() at time zone 'Asia/Bangkok')::date,'THB',3371,221,'approved',refundid,'{"source":"rw_native_vat_candidate","tax_state":"vat_recorded"}',accountant,a,now());
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_NATIVE_VAT_EVIDENCE_REQUIRED' then raise;end if;end;
 -- Existing Recycling exception remains usable (rollback dummy row).
 begin
  insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by)
  values(t,b,'sales_invoice','RCY-FIXTURE-COMPAT','Synthetic',(clock_timestamp() at time zone 'Asia/Bangkok')::date,'THB',3371,221,'draft',refundid,'{"source":"recycling","tax_state":"vat_recorded"}',accountant);
  raise exception 'FIXTURE_COMPAT_ROLLBACK';
 exception when others then if sqlerrm<>'FIXTURE_COMPAT_ROLLBACK' then raise;end if;end;
 if exists(
  select 1 from unnest(array['anon','authenticated','service_role']) r(role_name)
   cross join unnest(array['public.rw_native_vat_evidence_candidate_v1','public.rw_fiscal_issuance_candidate_v1']) tbl(table_name)
   cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) priv(privilege_name)
   where has_table_privilege(r.role_name,tbl.table_name,priv.privilege_name)
 ) or (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('rw_native_vat_evidence_candidate_v1','rw_fiscal_issuance_candidate_v1') and c.relrowsecurity)<>2 then raise exception 'RW_NATIVE_VAT_ACL';end if;
 begin perform public.rw_post_vat_sale_fixture_v1(t,b,a,s,req,invoice,salej,a,vatacct);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_VAT_APPROVAL_REQUIRED' then raise;end if;end;
 if not(public.rw_post_vat_sale_fixture_v1(t,b,a,s,req,invoice,salej,accountant,vatacct) @> '{"duplicate":false}') then raise exception 'RW_VAT_GL_POST';end if;
 begin
  perform app.rw_refund_original_ledger_v1(t,b,req,invoice,salej,'[]'::jsonb);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_REFUND_ORIGINAL_LINES' then raise;end if;end;
 begin
  perform app.rw_refund_original_ledger_v1(t,b,req,invoice,gen_random_uuid(),'[]'::jsonb);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_REFUND_ORIGINAL_DOCUMENT' then raise;end if;end;
 if has_function_privilege('authenticated','app.rw_refund_original_ledger_v1(uuid,uuid,uuid,uuid,uuid,jsonb)','EXECUTE') or has_function_privilege('service_role','app.rw_refund_original_ledger_v1(uuid,uuid,uuid,uuid,uuid,jsonb)','EXECUTE') then raise exception 'RW_REFUND_ORIGINAL_LEDGER_ACL';end if;
 raise notice 'RW_REFUND_ORIGINAL_DOCUMENT_AND_JOURNAL_NEGATIVE_SCOPE_PASS';
 if not(public.rw_post_vat_sale_fixture_v1(t,b,a,s,req,invoice,salej,accountant,vatacct) @> '{"duplicate":true}') then raise exception 'RW_VAT_GL_REPLAY';end if;
 if not exists(select 1 from public.finance_accounting_journal_lines where journal_id=salej and account_id=vatacct and debit_minor=0 and credit_minor=221) then raise exception 'RW_VAT_GL_OUTPUT';end if;
 if not(app.rw_fiscal_reconcile_period_fixture(t,b,req,vatacct,(now() at time zone 'Asia/Bangkok')::date,(now() at time zone 'Asia/Bangkok')::date) @> '{"eventCount":1,"saleCount":1,"refundCount":0,"netMinor":"3150","vatMinor":"221","settlementMinor":"3371","cogsMinor":"1200","grossProfitMinor":"1950","physicalCashVerified":false,"fiscalIssued":false}') then raise exception 'RW_FISCAL_PERIOD_SALE';end if;
 begin perform app.rw_fiscal_reconcile_period_fixture(t,b,gen_random_uuid(),vatacct,current_date,current_date);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_FISCAL_REPORT_SOURCE_REQUIRED' then raise;end if;end;
 begin perform app.rw_fiscal_reconcile_period_fixture(t,b,req,vatacct,current_date,current_date-1);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_FISCAL_REPORT_DATE_INVALID' then raise;end if;end;
 if has_function_privilege('service_role','app.rw_fiscal_reconcile_period_fixture(uuid,uuid,uuid,uuid,date,date)','execute') or has_function_privilege('authenticated','app.rw_fiscal_reconcile_period_fixture(uuid,uuid,uuid,uuid,date,date)','execute') then raise exception 'RW_FISCAL_REPORT_ACL';end if;
 -- Even a valid same-branch document is not the original native VAT sale.
 -- Both the forged evidence and unrelated source row must roll back together.
 begin
  insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by)
   values(t,b,'sales_invoice','UNRELATED-SOURCE-FIXTURE','Synthetic',(clock_timestamp() at time zone 'Asia/Bangkok')::date,'THB',3371,0,'draft',gen_random_uuid(),'{}',accountant) returning id into wrong_source;
  insert into public.rw_native_vat_evidence_candidate_v1(tenant_id,branch_id,request_id,finance_request_key,invoice_id,event_kind,order_id,request_hash,net_minor,vat_minor,total_minor,actor_id,accountant_id,source_document_id)
   select tenant_id,branch_id,request_id,refundid,invoice_id,'full_refund',order_id,request_hash,net_minor,vat_minor,total_minor,actor_id,accountant_id,wrong_source
   from public.rw_native_vat_evidence_candidate_v1 where tenant_id=t and branch_id=b and request_id=req and event_kind='sale';
  insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,source_document_id,request_key,request_snapshot,prepared_by,approved_by,approved_at)
   select t,b,'payment_voucher','FORGED-REFUND-SOURCE','Synthetic',(clock_timestamp() at time zone 'Asia/Bangkok')::date,'THB',total_minor,vat_minor,'approved',wrong_source,refundid,
    jsonb_build_object('source','rw_native_vat_candidate','tax_state','vat_recorded','kind',event_kind,'requestId',request_id,'orderId',order_id,'requestHash',request_hash,'invoiceId',invoice_id),accountant,a,clock_timestamp()
    from public.rw_native_vat_evidence_candidate_v1 where tenant_id=t and branch_id=b and finance_request_key=refundid;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_NATIVE_VAT_REFUND_SOURCE_REQUIRED' then raise;end if;end;
 if exists(select 1 from public.rw_native_vat_evidence_candidate_v1 where tenant_id=t and branch_id=b and finance_request_key=refundid) or exists(select 1 from public.finance_accounting_documents where id=wrong_source) then raise exception 'RW_NATIVE_VAT_FORGERY_ROLLBACK';end if;
 begin
  update public.rw_native_vat_evidence_candidate_v1 set vat_minor=vat_minor where tenant_id=t and branch_id=b and request_id=req and event_kind='sale';
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'finance_accounting_append_only' then raise;end if;end;
 begin
  delete from public.rw_native_vat_evidence_candidate_v1 where tenant_id=t and branch_id=b and request_id=req and event_kind='sale';
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'finance_accounting_append_only' then raise;end if;end;
 -- A valid sale/draft is insufficient after accountant revocation. Test the
 -- actual refund fixture, not only the standalone role helper. Subtransactions
 -- restore the synthetic role/profile; no real authorization is implied.
 begin
  update public.user_branch_roles set role='manager' where tenant_id=t and branch_id=b and user_id=accountant;
  if not found then raise exception 'RW_ACCOUNTANT_ROLE_MISSING';end if;
  perform public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,accountant,vatacct,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_VAT_APPROVAL_REQUIRED' then raise;end if;end;
 begin
  update public.users_profiles set is_active=false where id=accountant;
  if not found then raise exception 'RW_ACCOUNTANT_PROFILE_MISSING';end if;
  perform public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,accountant,vatacct,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_VAT_APPROVAL_REQUIRED' then raise;end if;end;
 begin
  perform public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,a,vatacct,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_VAT_APPROVAL_REQUIRED' then raise;end if;end;
 if exists(select 1 from public.rw_vat_refund_fixture_v1 where request_id=req)
 or exists(select 1 from public.finance_accounting_journals where id=refundj)
 or exists(select 1 from public.rw_native_vat_evidence_candidate_v1 where tenant_id=t and branch_id=b and finance_request_key=refundid)
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>0
 then raise exception 'RW_FISCAL_AUTH_REJECTION_SIDE_EFFECT';end if;
 raise notice 'RW VAT REFUND / ACCOUNTANT ROLE REVOCATION / INACTIVE ACCOUNT / SAME ACTOR REJECTED';
 begin perform public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,accountant,vatacct,repeat('0',64),'SYNTHETIC-CASH-RETURN');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_REFUND_DRAFT_CONFLICT' then raise;end if;end;

 -- Mere knowledge of the accountant UUID is not independent approval.
 begin
  perform public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,accountant,vatacct,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_INDEPENDENT_APPROVAL_REQUIRED' then raise;end if;end;
 insert into public.rw_fiscal_auth_session_fixture_v1(id,user_id,expires_at,aal) values(authsid,accountant,clock_timestamp()+interval '10 minutes','aal2');
 -- Claims are TEST DATA ONLY; no real JWT or MFA verification is asserted.
 perform set_config('request.jwt.claims',jsonb_build_object('sub',accountant,'session_id',authsid,'aal','aal2')::text,true);
 begin
  perform public.rw_approve_fiscal_refund_fixture_v1(t,b,req,draft,invoice,refundid,cn,refundj,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_AUTH_CONTEXT_REQUIRED' then raise;end if;end;
 set local role authenticated;
 perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'session_id',authsid,'aal','aal2')::text,true);
 begin
  perform public.rw_approve_fiscal_refund_fixture_v1(t,b,req,draft,invoice,refundid,cn,refundj,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_APPROVER_FORBIDDEN' then raise;end if;end;
 perform set_config('request.jwt.claims',jsonb_build_object('sub',accountant,'session_id',authsid,'aal','aal1')::text,true);
 begin
  perform public.rw_approve_fiscal_refund_fixture_v1(t,b,req,draft,invoice,refundid,cn,refundj,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_AUTH_CONTEXT_REQUIRED' then raise;end if;end;
 perform set_config('request.jwt.claims',jsonb_build_object('sub',accountant,'session_id',gen_random_uuid(),'aal','aal2')::text,true);
 begin
  perform public.rw_approve_fiscal_refund_fixture_v1(t,b,req,draft,invoice,refundid,cn,refundj,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_AUTH_SESSION_INVALID' then raise;end if;end;
 perform set_config('request.jwt.claims',jsonb_build_object('sub',accountant,'session_id',authsid,'aal','aal2')::text,true);
 begin
  perform public.rw_approve_fiscal_refund_fixture_v1(t,b,req,draft,invoice,refundid,cn,refundj,repeat('0',64),'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_APPROVAL_SCOPE_CONFLICT' then raise;end if;end;
 begin
  perform public.rw_approve_fiscal_refund_fixture_v1(t,b,req,draft,invoice,refundid,cn,refundj,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_REFUND_PHYSICAL_EVIDENCE_REQUIRED' then raise;end if;end;
 reset role;
 begin
  perform app.rw_refund_attest_physical_core_v1(t,b,a,s,req,refundid,h,3370,'SYNTHETIC-CASH-RETURN',repeat('a',64),repeat('b',64),'[]');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_REFUND_PHYSICAL_SCOPE' then raise;end if;end;
 begin
  perform app.rw_refund_attest_physical_core_v1(t,b,a,s,req,refundid,h,3371,'SYNTHETIC-CASH-RETURN',repeat('a',64),repeat('b',64),'[]');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_REFUND_PHYSICAL_ITEMS_CONFLICT' then raise;end if;end;
 perform app.rw_refund_attest_physical_core_v1(t,b,a,s,req,refundid,h,3371,'SYNTHETIC-CASH-RETURN',repeat('a',64),repeat('b',64),'[{"ingredientId":"00000000-0000-0000-0000-000000000051","pieces":6,"condition":"resalable"}]');
 begin
  update app.rw_refund_physical_evidence_v1 set amount_minor=amount_minor where tenant_id=t and branch_id=b and request_id=req;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'finance_accounting_append_only' then raise;end if;end;
 if has_table_privilege('authenticated','app.rw_refund_physical_evidence_v1','INSERT') or has_function_privilege('service_role','app.rw_refund_attest_physical_core_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,bigint,text,text,text,jsonb)','EXECUTE') then raise exception 'RW_REFUND_PHYSICAL_ACL';end if;
 raise notice 'RW_REFUND_PHYSICAL_OWNER_ATTESTATION_EXACT_CASH_AND_RETURN_ITEMS_PASS';
 set local role authenticated;
 approval:=public.rw_approve_fiscal_refund_fixture_v1(t,b,req,draft,invoice,refundid,cn,refundj,h,'SYNTHETIC-CASH-RETURN');
 reset role;
 perform set_config('request.jwt.claims','',true);
 if not exists(select 1 from public.rw_fiscal_approval_fixture_v1 where id=approval and accountant_id=accountant and actor_id=a and auth_session_id=authsid and amount_minor=3371 and draft_hash=h and physical_evidence_hash=(select evidence_hash from app.rw_refund_physical_evidence_v1 where tenant_id=t and branch_id=b and request_id=req)) then raise exception 'RW_FISCAL_APPROVAL_BINDING';end if;
 begin
  update public.rw_fiscal_auth_session_fixture_v1 set revoked_at=clock_timestamp() where id=authsid;
  perform public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,accountant,vatacct,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_INDEPENDENT_APPROVAL_REQUIRED' then raise;end if;end;
 begin
  update public.rw_fiscal_auth_session_fixture_v1 set expires_at=clock_timestamp()-interval '1 second' where id=authsid;
  perform public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,accountant,vatacct,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_INDEPENDENT_APPROVAL_REQUIRED' then raise;end if;end;
 begin
  perform public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,gen_random_uuid(),cn,refundj,accountant,vatacct,h,'SYNTHETIC-CASH-RETURN');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_INDEPENDENT_APPROVAL_REQUIRED' then raise;end if;end;
 begin
  update public.rw_fiscal_approval_fixture_v1 set draft_hash=draft_hash where id=approval;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'finance_accounting_append_only' then raise;end if;end;
 if exists(select 1 from public.rw_vat_refund_fixture_v1 where request_id=req)
 or exists(select 1 from public.finance_accounting_journals where id=refundj)
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>0
 or has_table_privilege('authenticated','public.rw_fiscal_approval_fixture_v1','insert')
 or has_table_privilege('service_role','public.rw_fiscal_approval_fixture_v1','insert')
 then raise exception 'RW_FISCAL_APPROVAL_REJECTION_SIDE_EFFECT';end if;
 raise notice 'RW FISCAL INDEPENDENT APPROVAL / SYNTHETIC CLAIM BINDING / REVOCATION / EXACT REFUND SCOPE PASSED';
 begin perform public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,accountant,vatacct,h,'SYNTHETIC-CASH-RETURN');raise exception 'SYNTHETIC_ROLLBACK';exception when others then if sqlerrm<>'SYNTHETIC_ROLLBACK' then raise;end if;end;
 if exists(select 1 from public.rw_vat_refund_fixture_v1 where request_id=req) or exists(select 1 from public.finance_accounting_journals where id=refundj) or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>0 then raise exception 'RW_VAT_REFUND_ROLLBACK';end if;
 if exists(select 1 from public.rw_fiscal_approval_consumption_fixture_v1 where approval_id=approval) then raise exception 'RW_FISCAL_CONSUMPTION_ROLLBACK';end if;
 -- Only the localhost marked clone runner may commit the already validated
 -- pre-refund synthetic sale/approval for the multi-connection test.
 if current_setting('rw.fixture_fiscal_race_seed',true)='true' then
  if exists(select 1 from public.rw_fiscal_approval_consumption_fixture_v1 where approval_id=approval)
   or not exists(select 1 from public.rw_fiscal_approval_fixture_v1 where id=approval and expires_at>clock_timestamp())
  then raise exception 'RW_FISCAL_RACE_SEED_INVALID';end if;
  return;
 end if;
 if not(public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,accountant,vatacct,h,'SYNTHETIC-CASH-RETURN') @> '{"status":"synthetic_refund_recorded","duplicate":false}') then raise exception 'RW_VAT_REFUND';end if;
 if not(public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,accountant,vatacct,h,'SYNTHETIC-CASH-RETURN') @> '{"duplicate":true}') then raise exception 'RW_VAT_REFUND_REPLAY';end if;
 if not exists(select 1 from public.rw_vat_refund_fixture_v1 where request_id=req and issued_snapshot->>'approvalId'=approval::text) or (select count(*) from public.rw_fiscal_approval_fixture_v1 where request_id=req)<>1 then raise exception 'RW_FISCAL_APPROVAL_CONSUMPTION';end if;
 if (select count(*) from public.rw_fiscal_approval_consumption_fixture_v1 where approval_id=approval and tenant_id=t and branch_id=b and request_id=req and refund_id=refundid)<>1 then raise exception 'RW_FISCAL_CONSUMPTION_COUNT';end if;
 set constraints all immediate;
 begin
  update public.rw_fiscal_approval_consumption_fixture_v1 set consumed_at=consumed_at where approval_id=approval;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'finance_accounting_append_only' then raise;end if;end;
 begin
  update public.rw_fiscal_auth_session_fixture_v1 set revoked_at=clock_timestamp() where id=authsid;
  if not(public.rw_refund_vat_fixture_v1(t,b,a,s,req,invoice,draft,refundid,cn,refundj,accountant,vatacct,h,'SYNTHETIC-CASH-RETURN') @> '{"duplicate":true}') then raise exception 'RW_FISCAL_REVOKED_SESSION_REPLAY';end if;
  raise exception 'RW_EXPECTED_REPLAY_ROLLBACK';
 exception when others then if sqlerrm<>'RW_EXPECTED_REPLAY_ROLLBACK' then raise;end if;end;
 if (select count(*) from public.rw_fiscal_approval_consumption_fixture_v1 where approval_id=approval)<>1
 or has_table_privilege('authenticated','public.rw_fiscal_approval_consumption_fixture_v1','insert')
 or has_table_privilege('service_role','public.rw_fiscal_approval_consumption_fixture_v1','insert') then raise exception 'RW_FISCAL_CONSUMPTION_ACL';end if;
 if not(app.rw_fiscal_reconcile_period_fixture(t,b,req,vatacct,(now() at time zone 'Asia/Bangkok')::date,(now() at time zone 'Asia/Bangkok')::date) @> '{"eventCount":2,"saleCount":1,"refundCount":1,"netMinor":"0","vatMinor":"0","settlementMinor":"0","cogsMinor":"0","grossProfitMinor":"0"}') then raise exception 'RW_FISCAL_PERIOD_NET';end if;
 if not(app.rw_fiscal_reconcile_period_fixture(t,b,req,vatacct,(now() at time zone 'Asia/Bangkok')::date-1,(now() at time zone 'Asia/Bangkok')::date-1) @> '{"eventCount":0,"saleCount":0,"refundCount":0,"netMinor":"0"}') then raise exception 'RW_FISCAL_PERIOD_OUTSIDE';end if;
 raise notice 'RW FISCAL PERIOD / CANONICAL DOCUMENT / EXACT JOURNAL / VAT AND COGS REVERSAL PASSED (SYNTHETIC)';
 begin
  perform app.rw_refund_restore_stock_v1(t,b,req,gen_random_uuid(),a,true);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_REFUND_STOCK_REPLAY_CONFLICT' then raise;end if;end;
 begin
  perform app.rw_refund_restore_stock_v1(t,b,req,refundid,a,false);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_REFUND_STOCK_CONFLICT' then raise;end if;end;
 if has_function_privilege('authenticated','app.rw_refund_restore_stock_v1(uuid,uuid,uuid,uuid,uuid,boolean)','EXECUTE') or has_function_privilege('service_role','app.rw_refund_restore_stock_v1(uuid,uuid,uuid,uuid,uuid,boolean)','EXECUTE') then raise exception 'RW_REFUND_STOCK_ACL';end if;
 raise notice 'RW_REFUND_EXACT_ACK_TENDER_ORIGINAL_STOCK_AND_RESTORE_REPLAY_PASS';
 raise notice 'RW FISCAL APPROVAL CONSUMPTION / ATOMIC ROLLBACK / HISTORICAL REPLAY PASSED';
 if (select count(*) from (select account_id from public.finance_accounting_journal_lines where journal_id in(salej,refundj) group by account_id having sum(debit_minor)=sum(credit_minor)) z)<>5 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>6 or (select count(*) from public.rw_vat_refund_fixture_v1 where request_id=req)<>1 or (select count(*) from public.payments where order_id=v_order and status='paid' and amount=33.71)<>1 then raise exception 'RW_VAT_REFUND_INVARIANT';end if;
 if (select count(*) from public.finance_accounting_documents d join public.finance_accounting_journals j on j.document_id=d.id where j.id in(salej,refundj) and d.tax_minor=221 and d.amount_minor=3371 and d.request_snapshot->>'source'='rw_native_vat_candidate')<>2 then raise exception 'RW_NATIVE_TAX_PERSISTENCE';end if;
 begin update public.finance_accounting_documents set tax_minor=0 where posted_journal_id=salej;raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_NATIVE_VAT_IMMUTABLE' then raise;end if;end;
 begin
  insert into public.rw_fiscal_issuance_candidate_v1 values(t,b,req,cn,invoice,refundid,'credit_note','SYNTHETIC-CN',3150,221,3150,221,'{}',repeat('a',64),now(),a,accountant);
  raise exception 'EXPECTED_FAILURE';
 exception when check_violation then if sqlerrm not like '%rw_fiscal_issuance_candidate_empty_fence%' then raise;end if;end;
 if has_function_privilege('service_role','public.rw_refund_vat_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text)','execute') then raise exception 'RW_VAT_REFUND_ACL';end if;
end $test$;
\if :rw_fiscal_race_seed
commit;
select 'RW FISCAL RACE PRE-REFUND SEED COMMITTED IN DISPOSABLE CLONE';
\else
rollback;
select 'RW ACTUAL SIGNATURE VAT WRITER / HISTORICAL REPLAY / ATOMIC RECOVERY FIXTURE PASSED';
\endif
