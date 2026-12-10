-- Runs inside the existing rollback-only opening fixture, never on live data.
\ir ../../../supabase/migrations/20261118164343_finance_accounting_v2_documents_journal.sql
\ir ../rw-opening-gl-reconciliation-candidate.sql
-- Dedicated document kind in this rollback fixture only; not a migration.
alter table public.finance_accounting_documents drop constraint finance_accounting_documents_document_kind_check;
alter table public.finance_accounting_documents add constraint finance_accounting_documents_document_kind_check check(document_kind in (
 'sales_quote','sales_order','delivery_note','sales_invoice','purchase_request','purchase_order','goods_receipt','supplier_bill',
 'expense_voucher','receipt_voucher','payment_voucher','other_income','bank_transfer','inventory_opening'));
do $test$
declare
 t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 owner_id uuid:='00000000-0000-0000-0000-000000000031'; accountant uuid:='00000000-0000-0000-0000-000000000032';
 p uuid:='00000000-0000-0000-0000-000000000043'; pending uuid:='00000000-0000-0000-0000-000000000045';
 inv uuid:=gen_random_uuid(); off uuid:=gen_random_uuid(); wrong uuid:=gen_random_uuid();
 doc uuid:=gen_random_uuid(); journal uuid:=gen_random_uuid(); req uuid; opening_req uuid;
 day date:='2026-12-01'; proof text:='fixture approved opening baseline'; snapshot jsonb; res jsonb;
begin
 if has_function_privilege('authenticated','public.rw_opening_gl_match_candidate(uuid,uuid,uuid,uuid,uuid,uuid,bigint,date,text)','execute')
 or has_function_privilege('anon','public.rw_opening_gl_match_candidate(uuid,uuid,uuid,uuid,uuid,uuid,bigint,date,text)','execute') then raise exception 'RW_OPENING_GL_ACL';end if;
 insert into public.finance_accounting_chart(id,tenant_id,account_code,account_name,account_type,created_by)
 values(inv,t,'FIXTURE-OPEN-INV','Fixture inventory','asset',accountant),(off,t,'FIXTURE-OPEN-OFF','Fixture offset','equity',accountant),(wrong,t,'FIXTURE-OPEN-WRONG','Fixture wrong account','asset',accountant);
 select request_id into req from public.rw_quantity_only_resolutions_v1 where product_id=p;
 select request_id into opening_req from public.rw_quantity_only_openings_v1 where product_id=p;
 snapshot:=jsonb_build_object('source','rw_opening','product_id',p,'opening_request_id',opening_req,'resolution_request_id',req,'opening_minor','2000','prior_minor','500','inventory_account_id',inv,'offset_account_id',off,'cutover',day,'evidence',proof);
 set local role service_role;
 res:=public.rw_opening_gl_match_candidate(t,b,accountant,p,inv,off,500,day,proof);
 if res->>'status' is distinct from 'journal_missing' or res->>'delta_minor' is distinct from '1500' then raise exception 'RW_OPENING_GL_MISSING';end if;
 res:=public.rw_opening_gl_match_candidate(t,b,accountant,pending,inv,off,0,day,proof);
 if res->>'status' is distinct from 'pending_cost' then raise exception 'RW_OPENING_GL_PENDING';end if;
 res:=public.rw_opening_gl_match_candidate(t,b,accountant,p,inv,off,2000,day,proof);
 if res->>'status' is distinct from 'existing_gl_baseline_required' then raise exception 'RW_OPENING_GL_ZERO_DELTA';end if;
 begin perform public.rw_opening_gl_match_candidate(t,b,owner_id,p,inv,off,500,day,proof);raise exception 'EXPECTED_FAILURE';exception when insufficient_privilege then null;end;
 begin perform public.rw_opening_gl_match_candidate(t,'00000000-0000-0000-0000-000000000012',accountant,p,inv,off,500,day,proof);raise exception 'EXPECTED_FAILURE';exception when insufficient_privilege then null;end;
 reset role;
 insert into public.finance_accounting_documents(id,tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
 values(doc,t,b,'inventory_opening','FIXTURE-OPEN-1','Synthetic opening',day,'THB',1500,0,'issued',req,snapshot,owner_id,accountant,now(),now());
 insert into public.finance_accounting_journals(id,tenant_id,branch_id,document_id,posting_key,event_type,currency,accounting_date,debit_total_minor,credit_total_minor,posted_by)
 values(journal,t,b,doc,'rw-opening/'||req::text,'document_issued','THB',day,1500,1500,accountant);
 update public.finance_accounting_documents set posted_journal_id=journal where id=doc;
 insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor)
 values(t,b,journal,1,inv,'THB',1500,0),(t,b,journal,2,wrong,'THB',0,1500);
 set local role service_role;
 res:=public.rw_opening_gl_match_candidate(t,b,accountant,p,inv,off,500,day,proof);
 if res->'matched' is distinct from 'false'::jsonb or res->>'status' is distinct from 'journal_mismatch' then raise exception 'RW_OPENING_GL_WRONG_ACCOUNT';end if;
 reset role;
 -- Fixture owner may temporarily disable the immutable trigger solely to repair
 -- synthetic test data; no application or service role is given this ability.
 alter table public.finance_accounting_journal_lines disable trigger finance_accounting_journal_lines_no_mutation;
 update public.finance_accounting_journal_lines set account_id=off where journal_id=journal and line_no=2;
 alter table public.finance_accounting_journal_lines enable trigger finance_accounting_journal_lines_no_mutation;
 set local role service_role;
 res:=public.rw_opening_gl_match_candidate(t,b,accountant,p,inv,off,500,day,proof);
 if res->'matched' is distinct from 'true'::jsonb or res->>'opening_minor' is distinct from '2000' or res->>'delta_minor' is distinct from '1500' then raise exception 'RW_OPENING_GL_EXACT_MATCH';end if;
 res:=public.rw_opening_gl_match_candidate(t,b,accountant,p,inv,off,501,day,proof);
 if res->'matched' is distinct from 'false'::jsonb then raise exception 'RW_OPENING_GL_PRIOR_MISMATCH';end if;
 res:=public.rw_opening_gl_match_candidate(t,b,accountant,p,inv,off,500,day,'wrong evidence');
 if res->'matched' is distinct from 'false'::jsonb then raise exception 'RW_OPENING_GL_EVIDENCE_MISMATCH';end if;
 if (select count(*) from public.finance_accounting_journals where tenant_id=t and branch_id=b)<>1 then raise exception 'RW_OPENING_GL_SIDE_EFFECT';end if;
 reset role;
end $test$;
select 'RW OPENING CANONICAL GL EXACT JOURNAL MATCH / WRONG ACCOUNT / SCOPE / NO WRITE PASSED (DISPOSABLE)';

\ir rw-opening-gl-posting-assertions.sql
