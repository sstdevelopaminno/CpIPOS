-- Rehearse a single real candidate chain, inside the native tier rollback savepoint.
-- The prior cash test leaves 12 units at THB 2; purchase 48 at THB 10.
do $$begin if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
\ir ../rw-procurement-lifecycle-extension-candidate.sql
insert into public.users_profiles(id) values('00000000-0000-0000-0000-000000000e01');
insert into public.user_branch_roles values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000e01','manager');
insert into public.rw_warehouses(tenant_id,id,code,name) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000e02','E2E-RW','Synthetic integration warehouse');
insert into public.rw_warehouse_balances(tenant_id,warehouse_id,sku) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000e02','A');
insert into public.finance_accounting_chart(id,tenant_id,account_code,account_name,account_type,created_by) values
('00000000-0000-0000-0000-000000000e10','00000000-0000-0000-0000-000000000001','TEST-E2E-I','Synthetic inventory','asset','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000e11','00000000-0000-0000-0000-000000000001','TEST-E2E-G','Synthetic GRNI','liability','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000e12','00000000-0000-0000-0000-000000000001','TEST-E2E-A','Synthetic AP','liability','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000e13','00000000-0000-0000-0000-000000000001','TEST-E2E-C','Synthetic cash','asset','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000e14','00000000-0000-0000-0000-000000000001','TEST-E2E-B','Synthetic bank','asset','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000e15','00000000-0000-0000-0000-000000000001','TEST-E2E-T','Synthetic transit','asset','00000000-0000-0000-0000-000000000032'),
('00000000-0000-0000-0000-000000000e16','00000000-0000-0000-0000-000000000001','TEST-E2E-S','Synthetic branch stock','asset','00000000-0000-0000-0000-000000000032');
insert into public.rw_finance_account_mapping values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000e02','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000e10','00000000-0000-0000-0000-000000000e15','00000000-0000-0000-0000-000000000e16');
set local role service_role;
do $chain$
declare
 t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';f uuid:='00000000-0000-0000-0000-000000000032';
 mgr uuid:='00000000-0000-0000-0000-000000000e01';w uuid:='00000000-0000-0000-0000-000000000e02';s uuid:='00000000-0000-0000-0000-000000000e03';pr uuid:='00000000-0000-0000-0000-000000000e04';po uuid:='00000000-0000-0000-0000-000000000e05';rc uuid:='00000000-0000-0000-0000-000000000e06';inv uuid:='00000000-0000-0000-0000-000000000e07';pay uuid:='00000000-0000-0000-0000-000000000e08';
 i uuid:='00000000-0000-0000-0000-000000000051';tr uuid;line_id uuid;approval_id uuid:=gen_random_uuid();decision_id uuid:=gen_random_uuid();dispatch_id uuid:=gen_random_uuid();receipt1 uuid:=gen_random_uuid();receipt2 uuid:=gen_random_uuid();ledger_id uuid;x jsonb;day date:=(now() at time zone 'Asia/Bangkok')::date;
begin
 if not exists(select 1 from public.ingredients where id=i and quantity_on_hand=12 and avg_unit_cost=2) then raise exception 'RW_E2E_OPENING_STOCK';end if;
 perform public.rw_create_supplier_candidate(t,b,a,s,'E2E-SUP','Synthetic integration supplier');
 perform public.rw_supplier_terms_save_candidate(t,b,a,s,0,30);
 perform public.rw_requisition_create_candidate(t,b,mgr,pr,s,w,1,'Synthetic integration purchase','[{"sku":"A","quantity":48,"unit_net_minor":1000}]');
 perform public.rw_requisition_approve_candidate(t,b,a,pr);
 perform public.rw_requisition_convert_candidate(t,b,mgr,pr,po,'E2E-PO');
 perform public.rw_approve_purchase_order_candidate(t,b,a,po);
 select id into strict line_id from public.rw_purchase_order_lines where tenant_id=t and order_id=po;
 x:=public.rw_receive_approved_po_candidate(t,b,a,po,line_id,rc,48);
 if x is distinct from public.rw_receive_approved_po_candidate(t,b,a,po,line_id,rc,48) then raise exception 'RW_E2E_RECEIPT_REPLAY';end if;
 perform public.rw_match_supplier_invoice_candidate(t,b,a,inv,po,'E2E-INV',day,day+30,'credit','synthetic-e2e-invoice',array[rc],48000,0);
 perform public.rw_propose_ap_payment_candidate(t,b,a,pay,inv,24000,'bank_transfer','synthetic-e2e-payment');
 perform public.rw_ap_configure_mapping_candidate(t,b,f,'00000000-0000-0000-0000-000000000e10','00000000-0000-0000-0000-000000000e11','00000000-0000-0000-0000-000000000e12','00000000-0000-0000-0000-000000000e13','00000000-0000-0000-0000-000000000e14');
 perform public.rw_ap_approve_review_candidate(t,b,f,'receipt',rc,'SYNTHETIC: integration receipt','no_vat_candidate');
 perform rw_ap_test_private.post_candidate(t,b,f,'receipt',rc);
 perform public.rw_ap_approve_review_candidate(t,b,f,'invoice',inv,'SYNTHETIC: integration invoice','no_vat_candidate');
 perform rw_ap_test_private.post_candidate(t,b,f,'invoice',inv);
 if not(public.rw_ap_outstanding_candidate(t,b,a) @> '{"postedOutstandingMinor":48000,"pendingPaymentMinor":24000}') then raise exception 'RW_E2E_AP_PROPOSAL_NOT_PAYMENT';end if;
 perform public.rw_ap_approve_review_candidate(t,b,f,'payment',pay,'SYNTHETIC: integration payment','no_vat_candidate');
 perform rw_ap_test_private.post_candidate(t,b,f,'payment',pay);
 if not(public.rw_ap_outstanding_candidate(t,b,a) @> '{"postedOutstandingMinor":24000,"pendingPaymentMinor":0,"aging":{"current":24000}}') then raise exception 'RW_E2E_AP_BALANCE';end if;
 x:=public.rw_create_draft_candidate(t,w,b,a,gen_random_uuid(),'[{"sku":"A","quantity":48}]');tr:=(x->>'transfer_id')::uuid;
 -- The transfer approval issuance is deliberately synthetic, as in the original warehouse suite.
 insert into public.rw_transfer_approvals(tenant_id,id,transfer_id,action,requester,approver,request_id,transfer_snapshot,expires_at)
 select h.tenant_id,approval_id,h.id,'approve_transfer',a,a,decision_id,
 jsonb_build_object('warehouse_id',h.warehouse_id,'destination_branch_id',h.destination_branch_id,'status',h.status,'lines',(select jsonb_agg(jsonb_build_object('sku',l.sku,'product',l.destination_product_id,'ingredient',l.destination_ingredient_id,'quantity',l.quantity) order by l.sku) from public.rw_warehouse_transfer_lines l where l.tenant_id=t and l.transfer_id=tr)),now()+interval '1 hour'
 from public.rw_warehouse_transfers h where h.tenant_id=t and h.id=tr;
 perform public.rw_transfer_decision_candidate(t,tr,a,decision_id,approval_id,'approve_transfer');
 perform public.rw_dispatch_candidate(t,tr,a,dispatch_id);
 if not exists(select 1 from public.rw_warehouse_balances where tenant_id=t and warehouse_id=w and sku='A' and quantity=0 and carrying_minor=0) then raise exception 'RW_E2E_DISPATCH';end if;
 perform public.rw_receive_candidate(t,tr,a,receipt1,'A',24);
 if not exists(select 1 from public.rw_warehouse_transfer_lines where tenant_id=t and transfer_id=tr and received=24 and dispatched_minor-received_minor=24000) then raise exception 'RW_E2E_TRANSIT';end if;
 x:=public.rw_receive_candidate(t,tr,a,receipt2,'A',24);
 if x is distinct from public.rw_receive_candidate(t,tr,a,receipt2,'A',24) then raise exception 'RW_E2E_TRANSFER_REPLAY';end if;
 if not exists(select 1 from public.ingredients where id=i and quantity_on_hand=60 and round(avg_unit_cost,4)=8.4) then raise exception 'RW_E2E_WEIGHTED_AVERAGE';end if;
 for ledger_id in select id from public.rw_warehouse_ledger where tenant_id=t and transfer_id=tr order by case event when 'dispatch' then 0 else 1 end,created_at,id loop
  perform public.rw_post_transfer_gl_candidate(t,b,f,ledger_id);
 end loop;
 if (select coalesce(sum(debit_minor-credit_minor),0) from public.finance_accounting_journal_lines where tenant_id=t and branch_id=b and account_id in('00000000-0000-0000-0000-000000000e10','00000000-0000-0000-0000-000000000e11','00000000-0000-0000-0000-000000000e15'))<>0 then raise exception 'RW_E2E_CLEARING_GL';end if;
 if (select coalesce(sum(debit_minor-credit_minor),0) from public.finance_accounting_journal_lines where tenant_id=t and branch_id=b and account_id='00000000-0000-0000-0000-000000000e16')<>48000 then raise exception 'RW_E2E_BRANCH_GL';end if;
 if (select coalesce(sum(debit_minor-credit_minor),0) from public.finance_accounting_journal_lines where tenant_id=t and branch_id=b and account_id='00000000-0000-0000-0000-000000000e12')<>-24000 then raise exception 'RW_E2E_AP_GL';end if;
end $chain$;
reset role;
