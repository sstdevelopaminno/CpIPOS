-- Owner provisions only synthetic chart mapping and tax registration evidence.
\ir ../rw-foundation-document-finance-candidate.sql
insert into public.finance_accounting_chart(id,tenant_id,account_code,account_name,account_type,created_by)
select ('00000000-0000-0000-0000-000000000'||v.suffix)::uuid,'00000000-0000-0000-0000-000000000001',v.code,v.code,v.kind,'00000000-0000-0000-0000-000000000032' from (values
 ('a01','TEST-RW-CASH','asset'),('a02','TEST-RW-CLEARING','asset'),('a03','TEST-RW-SALES','income'),('a04','TEST-RW-VAT','liability'),('a05','TEST-RW-COGS','expense'),('a06','TEST-RW-INVENTORY','asset')) v(suffix,code,kind);
insert into public.rw_finance_sales_test_mapping values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000a01','00000000-0000-0000-0000-000000000a02','00000000-0000-0000-0000-000000000a03','00000000-0000-0000-0000-000000000a04','00000000-0000-0000-0000-000000000a05','00000000-0000-0000-0000-000000000a06');
-- Existing tax registry requires separate trusted registration fixture;
-- project identity from writer, not mutable customer/catalog data.
insert into public.rw_test_document_identity(tenant_id,branch_id,order_id,seller,buyer,items,vat_registration_verified)
select d.tenant_id,d.branch_id,q.order_id,d.seller_snapshot,d.buyer_snapshot,d.item_snapshot,true
from public.rw_checkout_document_identity d join public.rw_checkout_quotes q using(tenant_id,branch_id,request_id);
set local role service_role;
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';acc uuid:='00000000-0000-0000-0000-000000000032';req uuid:='00000000-0000-0000-0000-0000000009a3';s jsonb;j jsonb;inv jsonb;oid uuid;before_gl bigint;
begin
 if public.rw_finance_exact_minor_candidate('1000.0000000000000000'::jsonb)<>1000 then raise exception 'RW_FINANCE_INTEGRAL_SCALE';end if;
 declare v jsonb;
 begin
 for v in select value from jsonb_array_elements('[1000.01,-1,1000000000000,"1000",null,{}]'::jsonb) loop
 begin perform public.rw_finance_exact_minor_candidate(v);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FINANCE_INVALID_MINOR' then raise;end if;end;
 end loop;
 end;
 select count(*) into before_gl from public.finance_accounting_journals;
 s:=public.rw_foundation_document_candidate(t,b,a,req);oid:=(s->>'orderId')::uuid;
 if not(s @> '{"paidMinor":2160,"cogsMinor":1200,"fiscal":{"netBeforeTaxMinor":2019,"vatMinor":141},"tender":{"cashReceivedMinor":2000,"changeMinor":840}}') then raise exception 'RW_FOUNDATION_DOCUMENT_RESULT';end if;
 if (s-'cogsMinor'-'shiftId'-'requestId'-'synthetic') is distinct from (public.rw_document_snapshot_test(t,b,a,oid)-'vatRegistrationVerified') then raise exception 'RW_FOUNDATION_DOCUMENT_BRIDGE_MISMATCH';end if;
 inv:=public.rw_issue_tax_document_test(t,b,a,oid,'full');
 if public.rw_issue_tax_document_test(t,b,a,oid,'full')->>'invoiceId' is distinct from inv->>'invoiceId' then raise exception 'RW_FOUNDATION_INVOICE_REPLAY';end if;
 j:=public.rw_sales_journal_proposal_candidate(t,b,acc,req);
 if not(j @> '{"debitTotalMinor":3360,"creditTotalMinor":3360,"posted":false,"lines":[{"role":"cash","debitMinor":1160},{"role":"provider_clearing","debitMinor":1000},{"role":"sales_revenue","creditMinor":2019},{"role":"output_vat","creditMinor":141},{"role":"cogs","debitMinor":1200},{"role":"inventory","creditMinor":1200}]}') or jsonb_array_length(j->'lines')<>6 then raise exception 'RW_FINANCE_PROPOSAL_FAILED';end if;
 if public.rw_sales_journal_proposal_candidate(t,b,acc,req) is distinct from j then raise exception 'RW_FINANCE_PROPOSAL_REPLAY';end if;
 if has_function_privilege('authenticated','public.rw_sales_journal_proposal_candidate(uuid,uuid,uuid,uuid)','execute') or has_table_privilege('service_role','public.rw_finance_sales_test_mapping','update') then raise exception 'RW_FINANCE_ACL';end if;
 begin perform public.rw_sales_journal_proposal_candidate(t,b,a,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'finance_accounting_actor_forbidden' then raise;end if;end;
 if (select count(*) from public.finance_accounting_journals)<>before_gl or (select count(*) from public.payments where order_id=oid)<>2 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>12 then raise exception 'RW_FINANCE_SIDE_EFFECT';end if;
end $test$;
reset role;
do $negative$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';acc uuid:='00000000-0000-0000-0000-000000000032';req uuid:='00000000-0000-0000-0000-0000000009a3';day date;
begin
 begin update public.rw_checkout_quote_lines set cogs_minor=1201 where request_id=req;perform public.rw_foundation_document_candidate(t,b,a,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_FOUNDATION_LINE_RECONCILIATION' then raise;end if;end;
 begin update public.rw_finance_sales_test_mapping set clearing_account=cash_account;perform public.rw_sales_journal_proposal_candidate(t,b,acc,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_FINANCE_MAPPING_INVALID' then raise;end if;end;
 -- Former cashier cannot request documents; authorized accountant can still reconcile.
 declare before_j jsonb;
 begin
 before_j:=public.rw_sales_journal_proposal_candidate(t,b,acc,req);
 begin
 update public.users_profiles set is_active=false where id=a;
 delete from public.user_branch_roles where tenant_id=t and branch_id=b and user_id=a;
 if public.rw_sales_journal_proposal_candidate(t,b,acc,req) is distinct from before_j then raise exception 'RW_HISTORICAL_CASHIER_CHANGED_JOURNAL';end if;
 begin perform public.rw_foundation_document_candidate(t,b,a,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 raise exception 'RW_RESTORE_FIXTURE_CASHIER';
 exception when others then if sqlerrm<>'RW_RESTORE_FIXTURE_CASHIER' then raise;end if;end;
 end;
 day:=((public.rw_foundation_document_candidate(t,b,a,req)->>'paidAtIso')::timestamptz at time zone 'Asia/Bangkok')::date;
 begin insert into public.finance_accounting_periods(tenant_id,branch_id,period_month,locked_at,locked_by) values(t,b,date_trunc('month',day)::date,now(),acc) on conflict(tenant_id,branch_id,period_month) do update set locked_at=now(),locked_by=acc;
 perform public.rw_sales_journal_proposal_candidate(t,b,acc,req);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'finance_accounting_period_locked' then raise;end if;end;
end $negative$;
select 'RW FOUNDATION DOCUMENT / BALANCED FINANCE PROPOSAL PASSED';
