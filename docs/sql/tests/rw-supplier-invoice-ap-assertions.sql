\set ON_ERROR_STOP on
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if; end $$;
begin;
\ir ../rw-procurement-lifecycle-extension-candidate.sql
-- Relax the legacy zero-tax constraint ONLY inside this rolled-back rehearsal.
alter table public.finance_accounting_documents drop constraint finance_accounting_documents_tax_minor_check;
alter table public.finance_accounting_documents add constraint rw_test_input_tax_check check(tax_minor>=0 and tax_minor<amount_minor and (tax_minor=0 or document_kind='supplier_bill'));
insert into public.users_profiles(id) values('00000000-0000-0000-0000-000000000034');
insert into public.user_branch_roles values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000034','manager');
insert into public.rw_warehouses(tenant_id,id,code,name) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000501','AP-TEST','Synthetic AP');
insert into public.rw_warehouse_balances(tenant_id,warehouse_id,sku) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000501','X');
insert into public.finance_accounting_chart(id,tenant_id,account_code,account_name,account_type,created_by) values
('00000000-0000-0000-0000-000000000601','00000000-0000-0000-0000-000000000001','TEST-RW-I','Synthetic inventory','asset','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000602','00000000-0000-0000-0000-000000000001','TEST-RW-G','Synthetic GRNI','liability','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000603','00000000-0000-0000-0000-000000000001','TEST-RW-A','Synthetic AP','liability','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000604','00000000-0000-0000-0000-000000000001','TEST-RW-C','Synthetic cash','asset','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000605','00000000-0000-0000-0000-000000000001','TEST-RW-B','Synthetic bank','asset','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000606','00000000-0000-0000-0000-000000000001','TEST-RW-V','Synthetic input VAT','asset','00000000-0000-0000-0000-000000000032');
insert into public.users_profiles(id) values('00000000-0000-0000-0000-000000000035');
insert into public.user_branch_roles values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000035','accountant');
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 owner_id uuid:='00000000-0000-0000-0000-000000000031'; manager_id uuid:='00000000-0000-0000-0000-000000000034';
 w uuid:='00000000-0000-0000-0000-000000000501'; s uuid:='00000000-0000-0000-0000-000000000502';
 po uuid:='00000000-0000-0000-0000-000000000503'; r1 uuid:='00000000-0000-0000-0000-000000000504'; r2 uuid:='00000000-0000-0000-0000-000000000505';
 inv uuid:='00000000-0000-0000-0000-000000000506'; inv2 uuid:='00000000-0000-0000-0000-000000000507';
 pay uuid:='00000000-0000-0000-0000-000000000508'; pay2 uuid:='00000000-0000-0000-0000-000000000509';
 vat_po uuid:='00000000-0000-0000-0000-00000000050b';vat_receipt uuid:='00000000-0000-0000-0000-00000000050c';vat_inv uuid:='00000000-0000-0000-0000-00000000050d';vat_pay uuid:='00000000-0000-0000-0000-00000000050e';vat_pay2 uuid:='00000000-0000-0000-0000-00000000050f';today date:=(now() at time zone 'Asia/Bangkok')::date;l uuid; result jsonb; journal_count bigint; pr uuid:='00000000-0000-0000-0000-00000000050a'; pr_lines jsonb:='[{"sku":"X","quantity":3,"unit_net_minor":100}]'; accountant uuid:='00000000-0000-0000-0000-000000000032';
begin
 if has_table_privilege('authenticated','public.rw_supplier_invoices','SELECT') or has_table_privilege('anon','public.rw_ap_payment_proposals','INSERT') then raise exception 'BROWSER_ACCESS_GRANTED'; end if;
 select count(*) into journal_count from public.finance_accounting_journals;
 perform public.rw_create_supplier_candidate(t,b,owner_id,s,'AP-SUP','Synthetic supplier');
 if not(public.rw_supplier_terms_save_candidate(t,b,owner_id,s,0,30) @> '{"revision":1,"termDays":30}') then raise exception 'RW_SUPPLIER_TERMS_SAVE';end if;
 begin perform public.rw_supplier_terms_save_candidate(t,b,owner_id,s,0,60);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_SUPPLIER_TERMS_CONFLICT' then raise;end if;end;
 perform public.rw_requisition_create_candidate(t,b,manager_id,pr,s,w,1,'Synthetic restock',pr_lines);
 if public.rw_requisition_create_candidate(t,b,manager_id,pr,s,w,1,'Synthetic restock',pr_lines)<>pr then raise exception 'RW_PR_REPLAY';end if;
 begin perform public.rw_requisition_convert_candidate(t,b,manager_id,pr,po,'AP-PO');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_REQUISITION_APPROVAL_REQUIRED' then raise;end if;end;
 perform public.rw_requisition_approve_candidate(t,b,owner_id,pr);
 begin perform public.rw_supplier_terms_save_candidate(t,b,owner_id,s,1,60);perform public.rw_requisition_convert_candidate(t,b,manager_id,pr,po,'AP-PO');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_SUPPLIER_TERMS_CONFLICT' then raise;end if;end;
 perform public.rw_requisition_convert_candidate(t,b,manager_id,pr,po,'AP-PO');
 if public.rw_requisition_convert_candidate(t,b,manager_id,pr,po,'AP-PO')<>po or not(public.rw_procurement_lifecycle_read_candidate(t,b,manager_id) @> jsonb_build_object('requisitions',jsonb_build_array(jsonb_build_object('id',pr,'order_id',po,'approved',true,'term_days',30)))) then raise exception 'RW_PR_CONVERSION';end if;
 perform public.rw_supplier_terms_save_candidate(t,b,owner_id,s,1,60);
 perform public.rw_approve_purchase_order_candidate(t,b,owner_id,po);
 select id into l from public.rw_purchase_order_lines where tenant_id=t and order_id=po;
 perform public.rw_receive_approved_po_candidate(t,b,owner_id,po,l,r1,1);
 perform public.rw_receive_approved_po_candidate(t,b,owner_id,po,l,r2,2);
 begin perform public.rw_match_supplier_invoice_candidate(t,b,owner_id,inv,po,'INV-1',(now() at time zone 'Asia/Bangkok')::date,(now() at time zone 'Asia/Bangkok')::date+30,'credit','synthetic-ref-1',array[r1,r2],300,21); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'VERIFIED_INPUT_VAT_REQUIRED' then raise; end if; end;
 begin perform public.rw_match_supplier_invoice_candidate(t,b,owner_id,inv,po,'INV-1',(now() at time zone 'Asia/Bangkok')::date,(now() at time zone 'Asia/Bangkok')::date+30,'credit','synthetic-ref-1',array[r1,r1],200,0); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'DUPLICATE_RECEIPT' then raise; end if; end;
 begin perform public.rw_match_supplier_invoice_candidate(t,b,owner_id,inv,po,'INV-1',(now() at time zone 'Asia/Bangkok')::date,(now() at time zone 'Asia/Bangkok')::date+30,'credit','synthetic-ref-1',array[r1,r2],301,0); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'INVOICE_AMOUNT_MISMATCH' then raise; end if; end;
 begin perform public.rw_match_supplier_invoice_candidate(t,b,owner_id,inv,po,'INV-1',(now() at time zone 'Asia/Bangkok')::date,(now() at time zone 'Asia/Bangkok')::date+60,'credit','synthetic-ref-1',array[r1,r2],300,0);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_SUPPLIER_TERMS_MISMATCH' then raise;end if;end;
 result:=public.rw_match_supplier_invoice_candidate(t,b,owner_id,inv,po,'INV-1',(now() at time zone 'Asia/Bangkok')::date,(now() at time zone 'Asia/Bangkok')::date+30,'credit','synthetic-ref-1',array[r1,r2],300,0);
 if result is distinct from public.rw_match_supplier_invoice_candidate(t,b,owner_id,inv,po,'INV-1',(now() at time zone 'Asia/Bangkok')::date,(now() at time zone 'Asia/Bangkok')::date+30,'credit','synthetic-ref-1',array[r2,r1],300,0) then raise exception 'INVOICE_RETRY'; end if;
 begin perform public.rw_match_supplier_invoice_candidate(t,b,owner_id,inv2,po,'INV-2',(now() at time zone 'Asia/Bangkok')::date,(now() at time zone 'Asia/Bangkok')::date,'cash','synthetic-ref-2',array[r1],100,0); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RECEIPT_ALREADY_INVOICED' then raise; end if; end;
 result:=public.rw_propose_ap_payment_candidate(t,b,owner_id,pay,inv,120,'bank_transfer','synthetic-pay-1');
 if result is distinct from public.rw_propose_ap_payment_candidate(t,b,owner_id,pay,inv,120,'bank_transfer','synthetic-pay-1') then raise exception 'PAY_RETRY'; end if;
 begin perform public.rw_propose_ap_payment_candidate(t,b,owner_id,pay2,inv,181,'cash','synthetic-pay-2'); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'AP_OVERPAYMENT_PROPOSAL' then raise; end if; end;
 perform public.rw_propose_ap_payment_candidate(t,b,owner_id,pay2,inv,180,'cash','synthetic-pay-2');
 if (select sum(amount_minor) from public.rw_ap_payment_proposals where tenant_id=t and invoice_id=inv)<>300 then raise exception 'PAYMENT_PROPOSAL_SUM'; end if;
 if (select quantity=3 and carrying_minor=300 from public.rw_warehouse_balances where tenant_id=t and warehouse_id=w and sku='X') is distinct from true then raise exception 'DUPLICATE_STOCK'; end if;
 result:=public.rw_ap_review_candidate(t,b,owner_id,false,po);
 if (result->>'matched_minor')::bigint<>300 or (result->>'proposed_minor')::bigint<>300
 or jsonb_array_length(result->'receipts')<>0 or jsonb_array_length(result->'invoices')<>1 then raise exception 'AP_QUEUE_TOTAL'; end if;
 result:=public.rw_ap_review_candidate(t,b,'00000000-0000-0000-0000-000000000032',true,null);
 if result->>'readOnly'<>'true' or result->>'glPosted'<>'false' or (result->>'matched_minor')::bigint<>300 then raise exception 'FINANCE_REVIEW_QUEUE'; end if;
 begin perform public.rw_ap_review_candidate(t,b,owner_id,true,null); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'finance_accounting_actor_forbidden' then raise; end if; end;
 begin perform public.rw_ap_review_candidate(t,'00000000-0000-0000-0000-000000000012',owner_id,false,null); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise; end if; end;
 if has_table_privilege('service_role','public.rw_supplier_invoices','UPDATE') then raise exception 'INVOICE_MUTATION_GRANTED'; end if;
 if (select count(*) from public.finance_accounting_journals)<>journal_count then raise exception 'UNAUTHORIZED_GL_POSTING'; end if;
 if not(public.rw_ap_outstanding_candidate(t,b,owner_id) @> '{"pendingInvoiceMinor":300,"postedOutstandingMinor":0,"pendingPaymentMinor":300}') then raise exception 'RW_AP_PENDING_BALANCE';end if;
 perform public.rw_ap_configure_mapping_candidate(t,b,accountant,'00000000-0000-0000-0000-000000000601','00000000-0000-0000-0000-000000000602','00000000-0000-0000-0000-000000000603','00000000-0000-0000-0000-000000000604','00000000-0000-0000-0000-000000000605','00000000-0000-0000-0000-000000000606');
 begin perform public.rw_ap_approve_review_candidate(t,b,accountant,'invoice',inv,'SYNTHETIC: fixture review','vat'); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'finance_accounting_rw_verified_vat_required' then raise; end if; end;
 perform public.rw_ap_approve_review_candidate(t,b,accountant,'invoice',inv,'SYNTHETIC: fixture review','no_vat_candidate');
 begin perform rw_ap_test_private.post_candidate(t,b,accountant,'invoice',inv); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'finance_accounting_rw_grni_required' then raise; end if; end;
 perform public.rw_ap_approve_review_candidate(t,b,accountant,'receipt',r1,'SYNTHETIC: fixture review','no_vat_candidate');
 perform public.rw_ap_approve_review_candidate(t,b,accountant,'receipt',r2,'SYNTHETIC: fixture review','no_vat_candidate');
 perform rw_ap_test_private.post_candidate(t,b,accountant,'receipt',r1);
 perform rw_ap_test_private.post_candidate(t,b,accountant,'receipt',r2);
 perform rw_ap_test_private.post_candidate(t,b,accountant,'invoice',inv);
 if rw_ap_test_private.post_candidate(t,b,accountant,'invoice',inv)->>'idempotent'<>'true' then raise exception 'RW_AP_POST_REPLAY'; end if;
 -- An independently authorized accountant is still not the original reviewer.
 begin perform rw_ap_test_private.post_candidate(t,b,'00000000-0000-0000-0000-000000000035','invoice',inv);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'finance_accounting_rw_review_required' then raise;end if;end;
 if (select count(*) from public.finance_accounting_journals)<>journal_count+3 then raise exception 'RW_AP_REPLAY_DUPLICATE_JOURNAL';end if;
 raise notice 'RW_AP_REPLAY_ORIGINAL_REVIEWER_AND_CANONICAL_JOURNAL_PASSED';
 result:=public.rw_ap_finance_report_candidate(t,b,accountant,(now() at time zone 'Asia/Bangkok')::date);
 if (result->>'outstanding_minor')::bigint<>300 or (result->>'posted_count')::int<>3 then raise exception 'RW_AP_AGING_BEFORE_PAYMENT'; end if;
 if not(public.rw_ap_outstanding_candidate(t,b,owner_id) @> '{"pendingInvoiceMinor":0,"postedOutstandingMinor":300,"pendingPaymentMinor":300}') then raise exception 'RW_AP_POSTED_BALANCE';end if;
 perform public.rw_ap_approve_review_candidate(t,b,accountant,'payment',pay,'SYNTHETIC: fixture payment evidence','no_vat_candidate');
 perform public.rw_ap_approve_review_candidate(t,b,accountant,'payment',pay2,'SYNTHETIC: fixture payment evidence','no_vat_candidate');
 perform rw_ap_test_private.post_candidate(t,b,accountant,'payment',pay);
 result:=public.rw_ap_finance_report_candidate(t,b,accountant,(now() at time zone 'Asia/Bangkok')::date);
 if (result->>'outstanding_minor')::bigint<>180 then raise exception 'RW_AP_AGING_PARTIAL'; end if;
 if not(public.rw_ap_outstanding_candidate(t,b,owner_id) @> '{"postedOutstandingMinor":180,"pendingPaymentMinor":180}') then raise exception 'RW_AP_PARTIAL_BALANCE';end if;
 perform rw_ap_test_private.post_candidate(t,b,accountant,'payment',pay2);
 result:=public.rw_ap_finance_report_candidate(t,b,accountant,(now() at time zone 'Asia/Bangkok')::date);
 if (result->>'outstanding_minor')::bigint<>0 or (result->>'posted_count')::int<>5 or (result->>'reconciliation_errors')::int<>0 then raise exception 'RW_AP_GL_RECONCILIATION'; end if;
 if (select count(*) from public.finance_accounting_journals)<>journal_count+5 then raise exception 'RW_AP_GL_COUNT'; end if;
 if not(public.rw_ap_outstanding_candidate(t,b,owner_id) @> '{"postedOutstandingMinor":0,"pendingPaymentMinor":0,"pendingInvoiceMinor":0}') then raise exception 'RW_AP_SETTLED_BALANCE';end if;
 if (select coalesce(sum(debit_minor-credit_minor),0) from public.finance_accounting_journal_lines where tenant_id=t and branch_id=b and account_id in('00000000-0000-0000-0000-000000000602','00000000-0000-0000-0000-000000000603'))<>0 then raise exception 'RW_AP_CLEARING_BALANCE'; end if;
 if has_function_privilege('authenticated','rw_ap_test_private.post_candidate(uuid,uuid,uuid,text,uuid)','EXECUTE') then raise exception 'RW_AP_BROWSER_POST'; end if;
 perform public.rw_create_purchase_order_candidate(t,b,manager_id,vat_po,'AP-VAT-PO',s,w,'[{"sku":"X","quantity":10,"unit_net_minor":10000}]');
 perform public.rw_approve_purchase_order_candidate(t,b,owner_id,vat_po);
 select id into strict l from public.rw_purchase_order_lines where tenant_id=t and order_id=vat_po;
 perform public.rw_receive_approved_po_candidate(t,b,owner_id,vat_po,l,vat_receipt,10);
 begin perform public.rw_attest_input_vat_candidate(t,b,accountant,vat_inv,s,'VAT-1',today,100000,6999,'SYNTHETIC: VAT 1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'VERIFIED_INPUT_VAT_REQUIRED' then raise;end if;end;
 perform public.rw_attest_input_vat_candidate(t,b,accountant,vat_inv,s,'VAT-1',today,100000,7000,'SYNTHETIC: VAT 1');
 perform public.rw_match_supplier_invoice_candidate(t,b,owner_id,vat_inv,vat_po,'VAT-1',today,today+30,'credit','synthetic-vat-doc',array[vat_receipt],100000,7000);
 perform public.rw_ap_approve_review_candidate(t,b,accountant,'receipt',vat_receipt,'SYNTHETIC: vat receipt','no_vat_candidate');
 perform rw_ap_test_private.post_candidate(t,b,accountant,'receipt',vat_receipt);
 begin perform public.rw_ap_approve_review_candidate(t,b,accountant,'invoice',vat_inv,'SYNTHETIC: vat invoice','no_vat_candidate');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'finance_accounting_rw_verified_vat_required' then raise;end if;end;
 perform public.rw_ap_approve_review_candidate(t,b,accountant,'invoice',vat_inv,'SYNTHETIC: vat invoice','verified_input_vat_candidate');
 perform rw_ap_test_private.post_candidate(t,b,accountant,'invoice',vat_inv);
 if rw_ap_test_private.post_candidate(t,b,accountant,'invoice',vat_inv)->>'idempotent' is distinct from 'true' then raise exception 'RW_AP_VAT_REPLAY';end if;
 if not(public.rw_ap_outstanding_candidate(t,b,owner_id) @> '{"postedOutstandingMinor":107000,"aging":{"current":107000}}') then raise exception 'RW_AP_VAT_GROSS';end if;
 if not exists(select 1 from public.rw_ap_gl_links g join public.finance_accounting_documents d on d.id=g.document_id join public.finance_accounting_journal_lines j on j.journal_id=g.journal_id where g.tenant_id=t and g.branch_id=b and g.source_id=vat_inv and d.tax_minor=7000 and d.amount_minor=107000 and j.account_id='00000000-0000-0000-0000-000000000606' and j.debit_minor=7000) then raise exception 'RW_AP_INPUT_VAT_GL';end if;
 perform public.rw_propose_ap_payment_candidate(t,b,owner_id,vat_pay,vat_inv,40000,'bank_transfer','synthetic-vat-pay1');
 perform public.rw_propose_ap_payment_candidate(t,b,owner_id,vat_pay2,vat_inv,67000,'cash','synthetic-vat-pay2');
 perform public.rw_ap_approve_review_candidate(t,b,accountant,'payment',vat_pay,'SYNTHETIC: vat payment','no_vat_candidate');
 perform rw_ap_test_private.post_candidate(t,b,accountant,'payment',vat_pay);
 if not(public.rw_ap_outstanding_candidate(t,b,owner_id) @> '{"postedOutstandingMinor":67000,"pendingPaymentMinor":67000,"aging":{"current":67000}}') then raise exception 'RW_AP_VAT_PARTIAL';end if;
 perform public.rw_ap_approve_review_candidate(t,b,accountant,'payment',vat_pay2,'SYNTHETIC: vat payment2','no_vat_candidate');
 perform rw_ap_test_private.post_candidate(t,b,accountant,'payment',vat_pay2);
 if rw_ap_test_private.post_candidate(t,b,accountant,'receipt',vat_receipt)->>'idempotent' is distinct from 'true' or rw_ap_test_private.post_candidate(t,b,accountant,'payment',vat_pay)->>'idempotent' is distinct from 'true' or rw_ap_test_private.post_candidate(t,b,accountant,'payment',vat_pay2)->>'idempotent' is distinct from 'true' then raise exception 'RW_AP_VAT_PAYMENT_REPLAY';end if;
 if (select count(*) from public.finance_accounting_allocations a join public.rw_ap_gl_links g on g.tenant_id=a.tenant_id and g.branch_id=a.branch_id and g.document_id=a.settlement_document_id where g.tenant_id=t and g.branch_id=b and g.source_id in(vat_pay,vat_pay2))<>2 then raise exception 'RW_AP_REPLAY_DUPLICATE_ALLOCATION';end if;
 raise notice 'RW_AP_EXACT_VAT_JOURNAL_AND_PAYMENT_ALLOCATION_REPLAY_PASSED';
 result:=public.rw_ap_finance_report_candidate(t,b,accountant,today);
 if (result->>'outstanding_minor')::bigint<>0 or (result->>'reconciliation_errors')::int<>0 then raise exception 'RW_AP_VAT_RECONCILE';end if;
end $test$;
-- Exercise the exact operational core against new source records; all changes roll back.
reset role;
create schema if not exists app;
\ir ../release/rw-finance-accountant-authorization.sql
\ir ../release/rw-ap-operational-writer.sql
\ir ../release/rw-ap-payment-writer.sql
\ir ../release/rw-ap-scoped-vat-authorization.sql
\ir ../release/rw-ap-verified-admission.sql
do $operational$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 a uuid:='00000000-0000-0000-0000-000000000032'; owner_id uuid:='00000000-0000-0000-0000-000000000031'; manager_id uuid:='00000000-0000-0000-0000-000000000034';
 w uuid:='00000000-0000-0000-0000-000000000501'; supplier uuid:='00000000-0000-0000-0000-000000000502';
 po uuid:=gen_random_uuid(); receipt uuid:=gen_random_uuid(); invoice uuid:=gen_random_uuid(); l uuid; j uuid; h text; day date:=(now() at time zone 'Asia/Bangkok')::date; baseline bigint;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 select count(*) into baseline from public.finance_accounting_journals;
 perform public.rw_create_purchase_order_candidate(t,b,manager_id,po,'AP-OP-PO',supplier,w,'[{"sku":"X","quantity":2,"unit_net_minor":500}]');
 perform public.rw_approve_purchase_order_candidate(t,b,owner_id,po);
 select id into strict l from public.rw_purchase_order_lines where tenant_id=t and order_id=po;
 perform public.rw_receive_approved_po_candidate(t,b,owner_id,po,l,receipt,2);
 perform public.rw_match_supplier_invoice_candidate(t,b,owner_id,invoice,po,'OP-INV',day,day+30,'credit','fixture-operational-evidence',array[receipt],1000,0);
 begin perform app.rw_ap_post_core_v1(t,b,a,'invoice',invoice);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_REVIEW_REQUIRED' then raise;end if;end;
 h:=app.rw_ap_review_core_v1(t,b,a,'invoice',invoice,'Reviewed exact supplier invoice');
 if length(h)<>64 then raise exception 'RW_AP_REVIEW_HASH';end if;
 begin perform app.rw_ap_post_core_v1(t,b,a,'invoice',invoice);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_GRNI_REQUIRED' then raise;end if;end;
 perform app.rw_ap_review_core_v1(t,b,a,'receipt',receipt,'Reviewed exact goods receipt');
 insert into public.finance_accounting_periods(tenant_id,branch_id,period_month,locked_at) values(t,b,date_trunc('month',day)::date,clock_timestamp()) on conflict(tenant_id,branch_id,period_month) do update set locked_at=excluded.locked_at;
 begin perform app.rw_ap_post_core_v1(t,b,a,'receipt',receipt);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_PERIOD_NOT_OPEN' then raise;end if;end;
 if (select count(*) from public.finance_accounting_journals)<>baseline then raise exception 'RW_AP_FAILED_POST_LEAK';end if;
 update public.finance_accounting_periods set locked_at=null where tenant_id=t and branch_id=b and period_month=date_trunc('month',day)::date;
 perform app.rw_ap_post_core_v1(t,b,a,'receipt',receipt);
 j:=(app.rw_ap_post_core_v1(t,b,a,'invoice',invoice)->>'journalId')::uuid;
 if not(app.rw_ap_post_core_v1(t,b,a,'invoice',invoice) @> jsonb_build_object('journalId',j,'idempotent',true)) then raise exception 'RW_AP_OPERATIONAL_REPLAY';end if;
 if (select count(*) from public.finance_accounting_journals)<>baseline+2 then raise exception 'RW_AP_OPERATIONAL_DUPLICATE';end if;
 if not exists(select 1 from public.finance_accounting_journal_lines where journal_id=j and line_no=1 and account_id='00000000-0000-0000-0000-000000000602' and debit_minor=1000) or not exists(select 1 from public.finance_accounting_journal_lines where journal_id=j and line_no=2 and account_id='00000000-0000-0000-0000-000000000603' and credit_minor=1000) then raise exception 'RW_AP_OPERATIONAL_GL';end if;
 begin perform app.rw_ap_post_core_v1(t,b,a,'payment',invoice);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_UNSUPPORTED' then raise;end if;end;
 begin perform app.rw_ap_post_core_v1(t,b,a,'invoice','00000000-0000-0000-0000-00000000050d');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_REVIEW_REQUIRED' then raise;end if;end;
 if has_function_privilege('authenticated','app.rw_ap_post_verified_v1(uuid,uuid,text,uuid)','EXECUTE') or has_function_privilege('service_role','app.rw_ap_post_core_v1(uuid,uuid,uuid,text,uuid)','EXECUTE') then raise exception 'RW_AP_OPERATIONAL_ACL';end if;
 raise notice 'RW_OPERATIONAL_AP_RECEIPT_AND_ZERO_VAT_INVOICE_ATOMIC_GL_REPLAY_PASS';
end $operational$;
-- Exact operational VAT core, new source records only. No live tax guard change.
do $vat$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 a uuid:='00000000-0000-0000-0000-000000000032'; a2 uuid:='00000000-0000-0000-0000-000000000035'; owner_id uuid:='00000000-0000-0000-0000-000000000031'; manager_id uuid:='00000000-0000-0000-0000-000000000034';
 w uuid:='00000000-0000-0000-0000-000000000501'; supplier uuid:='00000000-0000-0000-0000-000000000502';
 po uuid:=gen_random_uuid(); receipt uuid:=gen_random_uuid(); invoice uuid:=gen_random_uuid(); l uuid; j uuid; day date:=(now() at time zone 'Asia/Bangkok')::date; baseline bigint;
 pay1 uuid:=gen_random_uuid(); pay2 uuid:=gen_random_uuid(); pj uuid; statement_hash text:=repeat('c',64);
begin
 select count(*) into baseline from public.finance_accounting_journals;
 perform public.rw_create_purchase_order_candidate(t,b,manager_id,po,'AP-OP-VAT-PO',supplier,w,'[{"sku":"X","quantity":2,"unit_net_minor":500}]');
 perform public.rw_approve_purchase_order_candidate(t,b,owner_id,po);
 select id into strict l from public.rw_purchase_order_lines where tenant_id=t and order_id=po;
 perform public.rw_receive_approved_po_candidate(t,b,owner_id,po,l,receipt,2);
 perform public.rw_attest_input_vat_candidate(t,b,a,invoice,supplier,'OP-VAT-INV',day,1000,70,'SYNTHETIC: OP VAT evidence');
 -- A direct positive-tax insert with a forged evidence identity must be rejected
 -- even on a disposable schema without the live zero-tax CHECK.
 begin
  insert into public.rw_supplier_invoices(tenant_id,id,branch_id,order_id,supplier_id,invoice_no,invoice_date,due_date,evidence_ref,terms,currency,net_minor,tax_minor,prepared_by,request_snapshot)
  values(t,gen_random_uuid(),b,po,supplier,'OP-VAT-FAKE',day,day+30,'fixture-forged-vat','credit','THB',1000,70,owner_id,
    jsonb_build_object('order',po,'number','OP-VAT-FAKE','date',day,'net',1000,'tax',70));
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_SUPPLIER_VAT_EVIDENCE_DENIED' then raise;end if;end;
 -- The original Primary zero-tax CHECK still blocks the exact attested invoice.
 begin
  alter table public.rw_supplier_invoices add constraint rw_test_live_supplier_vat_gate check(tax_minor=0) not valid;
 perform public.rw_match_supplier_invoice_candidate(t,b,owner_id,invoice,po,'OP-VAT-INV',day,day+30,'credit','fixture-operational-vat',array[receipt],1000,70);
  raise exception 'EXPECTED_FAILURE';
 exception when check_violation then
  if exists(select 1 from public.rw_supplier_invoices x where x.tenant_id=t and x.id=invoice) or exists(select 1 from public.rw_supplier_invoice_receipts x where x.tenant_id=t and x.invoice_id=invoice) then raise exception 'RW_SUPPLIER_VAT_GATE_LEAK';end if;
 end;
 -- Regression for Codex P2: run the real legacy admission under service_role.
 -- No UPDATE grant on immutable evidence; only trigger's narrow lock is privileged.
 if has_table_privilege('service_role','public.rw_input_vat_evidence_candidate','UPDATE') then raise exception 'RW_VAT_EVIDENCE_UPDATE_GRANTED';end if;
 execute 'set local role service_role';
 perform public.rw_match_supplier_invoice_candidate(t,b,owner_id,invoice,po,'OP-VAT-INV',day,day+30,'credit','fixture-operational-vat',array[receipt],1000,70);
 execute 'reset role';
 raise notice 'RW_SUPPLIER_VAT_SERVICE_ROLE_LOCK_PASS';
 begin
  update public.rw_supplier_invoices x set tax_minor=0 where x.tenant_id=t and x.id=invoice;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_SUPPLIER_VAT_IDENTITY_IMMUTABLE' then raise;end if;end;
 -- Null/unknown GL source is rejected independently of a CHECK's NULL semantics.
 begin
  insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,due_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
  values(t,b,'supplier_bill','RW-UNKNOWN-VAT','Unknown source',day,day+30,'THB',1070,70,'issued',gen_random_uuid(),'{}'::jsonb,owner_id,a,now(),now());
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_AP_VAT_SCOPE_DENIED' then raise;end if;end;
 raise notice 'RW_SUPPLIER_VAT_ADMISSION_AND_UNKNOWN_GL_SOURCE_GUARD_PASS';
 begin perform app.rw_ap_review_core_v1(t,b,a2,'invoice',invoice,'Wrong attesting accountant');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_VERIFIED_VAT_REQUIRED' then raise;end if;end;
 -- Simulate missing evidence only within a rolled-back subtransaction.
 begin
  delete from public.rw_input_vat_evidence_candidate e where e.tenant_id=t and e.branch_id=b and e.invoice_id=invoice;
  perform app.rw_ap_review_core_v1(t,b,a,'invoice',invoice,'Missing verified VAT evidence');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_AP_VERIFIED_VAT_REQUIRED' then raise;end if;end;
 perform app.rw_ap_review_core_v1(t,b,a,'receipt',receipt,'Verified VAT goods receipt');
 perform app.rw_ap_post_core_v1(t,b,a,'receipt',receipt);
 perform app.rw_ap_review_core_v1(t,b,a,'invoice',invoice,'Verified exact VAT evidence');
 -- Apply the actual production VAT restriction as NOT VALID locally only,
 -- so existing fixture rows need not validate; new positive-VAT writes must fail.
 begin
  alter table public.finance_accounting_documents add constraint rw_test_live_vat_gate check(tax_minor=0 or (tax_minor>0 and tax_minor<=amount_minor and request_snapshot->>'source'='recycling' and request_snapshot->>'tax_state'='vat_recorded')) not valid;
  perform app.rw_ap_post_core_v1(t,b,a,'invoice',invoice);
  raise exception 'EXPECTED_FAILURE';
 exception when check_violation then
  if not exists(select 1 from public.rw_ap_gl_links where tenant_id=t and branch_id=b and source_id=receipt) or exists(select 1 from public.rw_ap_gl_links where tenant_id=t and branch_id=b and source_id=invoice) then raise exception 'RW_AP_VAT_GUARD_ROLLBACK';end if;
 end;
 if (select count(*) from public.finance_accounting_journals)<>baseline+1 then raise exception 'RW_AP_VAT_GUARD_LEAK';end if;
 -- Test the narrower proposed CHECK alongside the exact evidence trigger.
 -- Existing fixture rows are synthetic; NOT VALID affects new writes only.
 alter table public.finance_accounting_documents add constraint rw_test_scoped_vat_gate check(
  tax_minor=0 or (((tax_minor>0 and tax_minor<=amount_minor and request_snapshot->>'source'='recycling' and request_snapshot->>'tax_state'='vat_recorded') or
  (tax_minor>0 and tax_minor<amount_minor and document_kind='supplier_bill' and request_snapshot->>'source'='rw_ap_verified_v1' and request_snapshot->>'kind'='invoice')) is true)
 ) not valid;
 begin
  insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,due_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
  values(t,b,'supplier_bill','RW-FAKE-VAT','Fake invoice',day,day+30,'THB',1070,70,'issued',invoice,jsonb_build_object('source','rw_ap_verified_v1','kind','invoice','source_id',invoice,'source_hash',repeat('0',64)),owner_id,a,now(),now());
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_AP_VAT_EVIDENCE_DENIED' then raise;end if;end;
 j:=(app.rw_ap_post_core_v1(t,b,a,'invoice',invoice)->>'journalId')::uuid;
 if not(app.rw_ap_post_core_v1(t,b,a,'invoice',invoice) @> jsonb_build_object('journalId',j,'idempotent',true)) then raise exception 'RW_AP_VAT_OPERATIONAL_REPLAY';end if;
 if (select count(*) from public.finance_accounting_journals)<>baseline+2 or not exists(select 1 from public.finance_accounting_journal_lines where journal_id=j and line_no=3 and account_id='00000000-0000-0000-0000-000000000606' and debit_minor=70) or not exists(select 1 from public.finance_accounting_documents d join public.finance_accounting_journals z on z.document_id=d.id where z.id=j and d.tax_minor=70 and d.amount_minor=1070) then raise exception 'RW_AP_VAT_OPERATIONAL_GL';end if;
 begin
  update public.finance_accounting_documents set tax_minor=0,request_snapshot='{"source":"recycling","tax_state":"vat_recorded"}' where tenant_id=t and branch_id=b and posted_journal_id=j;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_AP_VAT_IDENTITY_IMMUTABLE' then raise;end if;end;
 raise notice 'RW_OPERATIONAL_AP_VERIFIED_INPUT_VAT_EXACT_GL_AND_LIVE_GUARD_ROLLBACK_PASS';
 perform public.rw_propose_ap_payment_candidate(t,b,owner_id,pay1,invoice,400,'bank_transfer','fixture-proposal-1');
 perform public.rw_propose_ap_payment_candidate(t,b,owner_id,pay2,invoice,670,'bank_transfer','fixture-proposal-2');
 begin perform app.rw_ap_post_bank_core_v1(t,b,a,pay1);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_BANK_EVIDENCE_REQUIRED' then raise;end if;end;
 begin perform app.rw_ap_attest_bank_core_v1(t,b,a,pay1,401,'BANK-FIX-0001',statement_hash,day);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_BANK_EVIDENCE_INVALID' then raise;end if;end;
 perform app.rw_ap_attest_bank_core_v1(t,b,a,pay1,400,'BANK-FIX-0001',statement_hash,day);
 begin perform app.rw_ap_attest_bank_core_v1(t,b,a,pay2,670,'BANK-FIX-0001',statement_hash,day);raise exception 'EXPECTED_FAILURE';exception when unique_violation then null;end;
 begin perform app.rw_ap_post_bank_core_v1(t,b,a2,pay1);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_BANK_EVIDENCE_REQUIRED' then raise;end if;end;
 -- All journal and allocation writes must disappear on rollback.
 begin perform app.rw_ap_post_bank_core_v1(t,b,a,pay1);raise exception 'RW_TEST_FORCED_ROLLBACK';exception when others then if sqlerrm<>'RW_TEST_FORCED_ROLLBACK' then raise;end if;end;
 if (select count(*) from public.finance_accounting_journals)<>baseline+2 or exists(select 1 from public.rw_ap_gl_links where tenant_id=t and branch_id=b and source_id=pay1) then raise exception 'RW_AP_BANK_ATOMICITY';end if;
 pj:=(app.rw_ap_post_bank_core_v1(t,b,a,pay1)->>'journalId')::uuid;
 if not(app.rw_ap_post_bank_core_v1(t,b,a,pay1) @> jsonb_build_object('journalId',pj,'idempotent',true)) then raise exception 'RW_AP_BANK_REPLAY';end if;
 perform app.rw_ap_attest_bank_core_v1(t,b,a,pay2,670,'BANK-FIX-0002',statement_hash,day);
 perform app.rw_ap_post_bank_core_v1(t,b,a,pay2);
 if (select count(*) from public.finance_accounting_journals)<>baseline+4 or (select sum(al.amount_minor) from public.finance_accounting_allocations al join public.finance_accounting_journals z on z.document_id=al.source_document_id where z.id=j)<>1070 then raise exception 'RW_AP_BANK_SETTLEMENT';end if;
 if has_function_privilege('authenticated','app.rw_ap_post_bank_verified_v1(uuid,uuid,uuid)','EXECUTE') or has_table_privilege('service_role','app.rw_ap_bank_evidence_v1','INSERT') then raise exception 'RW_AP_BANK_ACL';end if;
 raise notice 'RW_OPERATIONAL_AP_BANK_EVIDENCE_ATOMIC_PARTIAL_SETTLEMENT_REPLAY_PASS';
end $vat$;
-- Verify that the new private admission is fail-closed, then exercise an
-- explicitly enrolled synthetic branch inside this rollback-only transaction.
create table if not exists public.tenant_data_lifecycle(tenant_id uuid primary key,data_home text,desired_data_home text,lifecycle_status text,migration_status text,access_locked boolean,lock_reason text);
create table if not exists public.tenant_subscription_runtime(tenant_id uuid primary key,lifecycle_status text,access_locked boolean,lock_reason text,expires_at timestamptz);
do $admission$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 a uuid:='00000000-0000-0000-0000-000000000032'; owner_id uuid:='00000000-0000-0000-0000-000000000031'; manager_id uuid:='00000000-0000-0000-0000-000000000034';
 w uuid:='00000000-0000-0000-0000-000000000501'; supplier uuid:='00000000-0000-0000-0000-000000000502';
 po uuid:=gen_random_uuid(); receipt uuid:=gen_random_uuid(); invoice uuid:=gen_random_uuid(); l uuid;
 day date:=(clock_timestamp() at time zone 'Asia/Bangkok')::date; result jsonb;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 begin perform app.rw_ap_require_release_v1(t,b);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_RELEASE_DISABLED' then raise;end if;end;
 if has_function_privilege('authenticated','app.rw_ap_match_input_verified_v1(uuid,uuid,uuid,uuid,text,date,date,text,text,uuid[],bigint,bigint)','EXECUTE')
 or has_function_privilege('service_role','app.rw_ap_attest_input_core_v1(uuid,uuid,uuid,uuid,uuid,text,date,bigint,bigint,text)','EXECUTE')
 or has_table_privilege('service_role','app.rw_ap_release_v1','INSERT') then raise exception 'RW_AP_RELEASE_ACL';end if;
 -- The only removal of the new empty fence is inside this disposable transaction.
 alter table app.rw_ap_release_v1 drop constraint rw_ap_release_empty_fence;
 insert into app.rw_ap_release_v1(tenant_id,branch_id,enabled,revision,approval_ref,approved_by,input_vat_bps,vat_from,vat_until)
 values(t,b,true,1,'UAT-AP-SCOPE-APPROVAL',owner_id,700,day-1,day+1);
 insert into public.tenant_data_lifecycle(tenant_id,data_home,desired_data_home,lifecycle_status,migration_status,access_locked,lock_reason)
 values(t,'primary','primary','active','idle',false,null);
 insert into public.tenant_subscription_runtime(tenant_id,lifecycle_status,access_locked,lock_reason,expires_at)
 values(t,'active',false,null,clock_timestamp()+interval '1 day');
 insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref)
 values(t,b,'readiness',owner_id,'UAT-AP-READINESS') on conflict(tenant_id,branch_id) do update set stage='readiness';
 perform app.rw_ap_require_release_v1(t,b);
 perform public.rw_create_purchase_order_candidate(t,b,manager_id,po,'AP-VERIFIED-PO',supplier,w,'[{"sku":"X","quantity":2,"unit_net_minor":500}]');
 perform public.rw_approve_purchase_order_candidate(t,b,owner_id,po);
 select id into strict l from public.rw_purchase_order_lines where tenant_id=t and order_id=po;
 perform public.rw_receive_approved_po_candidate(t,b,owner_id,po,l,receipt,2);
 begin perform app.rw_ap_match_input_core_v1(t,b,owner_id,invoice,po,'AP-VERIFIED-INV',day,day+30,'credit','fixture-invoice-verified',array[receipt],1000,70);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'VERIFIED_INPUT_VAT_REQUIRED' then raise;end if;end;
 begin perform app.rw_ap_attest_input_core_v1(t,b,a,invoice,po,'AP-VERIFIED-INV',day,1000,69,'UAT-DOC-VERIFIED-001');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'VERIFIED_INPUT_VAT_REQUIRED' then raise;end if;end;
 perform app.rw_ap_attest_input_core_v1(t,b,a,invoice,po,'AP-VERIFIED-INV',day,1000,70,'UAT-DOC-VERIFIED-001');
 result:=app.rw_ap_match_input_core_v1(t,b,owner_id,invoice,po,'AP-VERIFIED-INV',day,day+30,'credit','fixture-invoice-verified',array[receipt],1000,70);
 if result->>'id' is distinct from invoice::text then raise exception 'RW_AP_ADMISSION_RESULT';end if;
 if app.rw_ap_match_input_core_v1(t,b,owner_id,invoice,po,'AP-VERIFIED-INV',day,day+30,'credit','fixture-invoice-verified',array[receipt],1000,70) is distinct from result then raise exception 'RW_AP_ADMISSION_REPLAY';end if;
 if (select count(*) from public.rw_supplier_invoice_receipts x where x.tenant_id=t and x.invoice_id=invoice)<>1 then raise exception 'RW_AP_ADMISSION_DUPLICATE';end if;
 update public.tenant_data_lifecycle set access_locked=true where tenant_id=t;
 begin perform app.rw_ap_require_release_v1(t,b);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_LIFECYCLE_DENIED' then raise;end if;end;
 update public.tenant_data_lifecycle set access_locked=false where tenant_id=t;
 update app.rw_ap_release_v1 set enabled=false where tenant_id=t and branch_id=b;
 begin perform app.rw_ap_require_release_v1(t,b);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AP_RELEASE_DISABLED' then raise;end if;end;
 raise notice 'RW_AP_PRIVATE_VAT_ADMISSION_RELEASE_SCOPE_REPLAY_LIFECYCLE_PASS';
end $admission$;
rollback;
select 'SUPPLIER INVOICE MATCH AND AP PROPOSALS PASSED';
select 'RW SUPPLIER TERMS / REQUISITION APPROVAL / EXACT PO CONVERSION / POSTED AP BALANCE PASSED (DISPOSABLE)';
select 'RW ATTESTED INPUT VAT / GROSS AP / THREE-LINE JOURNAL / PARTIAL SETTLEMENT / AGING PASSED (DISPOSABLE)';
