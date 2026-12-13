create table public.rw_canonical_test_fiscal_policy (
 id uuid primary key,tenant_id uuid not null references public.tenants(id),branch_id uuid references public.branches(id),
 revision bigint not null check(revision>0),vat_mode text not null check(vat_mode in ('disabled','inclusive','exclusive')),
 rate_bps integer not null check(rate_bps between 0 and 10000),max_discount_bps integer not null check(max_discount_bps between 0 and 10000),
 check((vat_mode='disabled')=(rate_bps=0))
);
create unique index rw_test_fiscal_tenant on public.rw_canonical_test_fiscal_policy(tenant_id) where branch_id is null;
create unique index rw_test_fiscal_branch on public.rw_canonical_test_fiscal_policy(tenant_id,branch_id) where branch_id is not null;
alter table public.rw_canonical_test_fiscal_policy enable row level security;
revoke all on public.rw_canonical_test_fiscal_policy from public,anon,authenticated,service_role;
-- Row locking requires UPDATE privilege; grant only the nonfinancial revision column in the disposable fixture.
grant select,update(revision) on public.rw_canonical_test_fiscal_policy to service_role;

insert into public.rw_canonical_test_fiscal_policy values('00000000-0000-0000-0000-000000000c21','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',1,'exclusive',700,1000);
alter table public.tenants add column name text not null default 'Synthetic seller',add column display_name text,add column company_address text,add column contact_phone text,add column logo_url text;
alter table public.branches add column name text not null default 'Synthetic branch',add column address text;
grant select on public.tenants to service_role;
\ir ../rw-quotation-sales-order-candidate.sql
\ir ../rw-order-lifecycle-candidate.sql
\ir ../rw-credit-receivable-candidate.sql
\ir ../rw-ar-accounting-lifecycle-candidate.sql
\ir ../rw-credit-profitability-candidate.sql
\ir ../rw-executive-sales-candidate.sql
insert into public.rw_ar_period_candidate values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',date_trunc('month',clock_timestamp() at time zone 'Asia/Bangkok')::date,null);
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';q uuid:='00000000-0000-0000-0000-000000000c22';m uuid:='00000000-0000-0000-0000-000000000c01';policy uuid:='00000000-0000-0000-0000-000000000c21';prod uuid;rev timestamptz;lines jsonb;x jsonb;y jsonb;stock_count bigint; pay uuid:='00000000-0000-0000-0000-000000000c24';pay2 uuid:='00000000-0000-0000-0000-000000000c25';q3 uuid:='00000000-0000-0000-0000-000000000c26';ar jsonb;docs jsonb;note_id uuid:='00000000-0000-0000-0000-000000000c27'; q2 uuid:='00000000-0000-0000-0000-000000000c23';ingredient uuid;
begin
 x:=public.rw_catalog_save_v1(t,b,a,null,null,'000789','Quotation sample','Catalog',25,null,null,23,false);
 prod:=(x->>'id')::uuid;rev:=(x->>'updated_at')::timestamptz;
 x:=public.rw_catalog_price_tiers_save_candidate(t,b,a,prod,rev,6,24,'[{"minBaseUnits":6,"unitPriceSatang":2300},{"minBaseUnits":48,"unitPriceSatang":2050}]');rev:=(x->>'revision')::timestamptz;
 perform public.rw_promotion_config_save_candidate(t,b,a,2,'[{"id":"vip","name":"VIP"}]',jsonb_build_array(jsonb_build_object('memberId',m,'groupId','vip')),jsonb_build_array(jsonb_build_object('id','vip','productId',prod,'groupId','vip','mode','both','minimumBaseUnits',24,'priority',200,'startsAt','2020-01-01T00:00:00Z','endsAt','2099-01-01T00:00:00Z','benefit','{"kind":"unit_price","unitMinor":1950}'::jsonb)));
 lines:=jsonb_build_array(jsonb_build_object('product_id',prod,'unit','carton','quantity',2,'revision',rev));
 select count(*) into stock_count from public.stock_movements;
 x:=public.rw_quotation_create_candidate(t,b,a,q,m,3,'wholesale',policy,1,7,'เงินสด',lines);
 if not(x @> '{"groupId":"vip","fiscal":{"subtotalMinor":98400,"discountMinor":4800,"vatMinor":6552,"grandTotalMinor":100152},"checkoutEnabled":false,"stockReserved":false,"duplicate":false}') then raise exception 'RW_QUOTATION_TOTALS';end if;
 if not(public.rw_quotation_create_candidate(t,b,a,q,m,3,'wholesale',policy,1,7,'เงินสด',lines) @> '{"duplicate":true}') then raise exception 'RW_QUOTATION_REPLAY';end if;
 begin perform public.rw_quotation_create_candidate(t,b,a,q,m,3,'wholesale',policy,1,8,'เงินสด',lines);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_QUOTATION_CONFLICT' then raise;end if;end;
 begin update public.mobile_members set status='inactive' where id=m;perform public.rw_quotation_convert_candidate(t,b,a,q);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROMOTION_MEMBER_DENIED' then raise;end if;end;
 begin perform public.rw_quotation_convert_candidate(t,b,a,q);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ACCEPTANCE_REQUIRED' then raise;end if;end;
 if x->>'quotationNo' !~ '^QT-[0-9]{6}-000001$' or x->'seller'->>'name'<>'Synthetic seller' then raise exception 'RW_DOCUMENT_NUMBER_OR_SELLER';end if;
 perform public.rw_quotation_accept_candidate(t,b,a,q,'Synthetic customer approval');
 if not(public.rw_quotation_accept_candidate(t,b,a,q,'Synthetic customer approval') @> '{"duplicate":true}') then raise exception 'RW_ACCEPTANCE_REPLAY';end if;
 y:=public.rw_quotation_convert_candidate(t,b,a,q);
 if not(y @> '{"status":"pending_fulfillment","paymentRecorded":false,"stockReserved":false,"duplicate":false}') or y->'quotation'<>x-'duplicate' then raise exception 'RW_SO_SNAPSHOT';end if;
 if not(public.rw_quotation_convert_candidate(t,b,a,q) @> '{"duplicate":true}') or (select count(*) from public.rw_sales_order_candidate where quotation_id=q)<>1 or (select count(*) from public.stock_movements)<>stock_count then raise exception 'RW_SO_SIDE_EFFECT';end if;
 if y->>'salesOrderNo' !~ '^SO-[0-9]{6}-000001$' then raise exception 'RW_DOCUMENT_NUMBER';end if;
 x:=public.rw_quotation_create_candidate(t,b,a,q2,m,3,'wholesale',policy,1,7,'เงินสด',lines);
 if x->>'quotationNo' !~ '^QT-[0-9]{6}-000002$' then raise exception 'RW_DOCUMENT_SEQUENCE';end if;
 perform public.rw_quotation_accept_candidate(t,b,a,q2,'Synthetic approval 2');
 perform public.rw_quotation_convert_candidate(t,b,a,q2);
 select ingredient_id into strict ingredient from public.recipes where product_id=prod;
 update public.ingredients set quantity_on_hand=60,avg_unit_cost=10 where id=ingredient;
 perform public.rw_order_lifecycle_candidate(t,b,a,q,'reserve','Synthetic reservation');
 if (select quantity_on_hand from public.ingredients where id=ingredient)<>60 then raise exception 'RW_RESERVE_PHYSICAL_SIDE_EFFECT';end if;
 begin perform public.rw_order_lifecycle_candidate(t,b,a,q2,'reserve','Synthetic reservation 2');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_ORDER_STOCK_INSUFFICIENT' then raise;end if;end;
 perform public.rw_order_lifecycle_candidate(t,b,a,q,'release','Synthetic release');
 perform public.rw_order_lifecycle_candidate(t,b,a,q2,'reserve','Synthetic reservation 2');
 if has_table_privilege('authenticated','public.rw_receivable_candidate','insert') or has_function_privilege('anon','public.rw_credit_fulfill_candidate(uuid,uuid,uuid,uuid,integer,text)','execute') then raise exception 'RW_AR_ACL';end if;
 if not(public.rw_credit_account_read_candidate(t,b,a,m) @> '{"revision":0,"enabled":false,"availableMinor":0}') then raise exception 'RW_CREDIT_DEFAULT';end if;
 perform public.rw_credit_account_save_candidate(t,b,a,m,0,100000,30,true);
 begin perform public.rw_credit_fulfill_candidate(t,b,a,q2,1,'Synthetic delivery');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CREDIT_LIMIT_EXCEEDED' then raise;end if;end;
 if (select quantity_on_hand from public.ingredients where id=ingredient)<>60 or public.rw_order_lifecycle_state_candidate(t,b,a,q2)->>'status'<>'reserved' then raise exception 'RW_CREDIT_REJECTION_SIDE_EFFECT';end if;
 perform public.rw_credit_account_save_candidate(t,b,a,m,1,150000,30,true);
 begin perform public.rw_credit_fulfill_candidate(t,b,a,q2,1,'Synthetic delivery');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CREDIT_CONFLICT' then raise;end if;end;
 begin update public.rw_ar_period_candidate set locked_at=clock_timestamp() where tenant_id=t and branch_id=b;perform public.rw_credit_fulfill_candidate(t,b,a,q2,2,'Synthetic delivery');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AR_PERIOD_CLOSED' then raise;end if;end;
 if (select quantity_on_hand from public.ingredients where id=ingredient)<>60 or exists(select 1 from public.rw_receivable_candidate where quotation_id=q2) or exists(select 1 from public.rw_ar_posting_candidate where quotation_id=q2) then raise exception 'RW_AR_POST_ROLLBACK';end if;
 ar:=public.rw_credit_fulfill_candidate(t,b,a,q2,2,'Synthetic delivery');
 docs:=public.rw_ar_documents_candidate(t,b,a,q2);
 if not(docs @> '{"canonicalGlPosted":false,"documents":[{"kind":"CI","amountMinor":100152,"journalLines":[{"accountRole":"receivable","debitMinor":100152,"creditMinor":0},{"accountRole":"sales_revenue","debitMinor":0,"creditMinor":93600},{"accountRole":"output_vat","debitMinor":0,"creditMinor":6552}]}]}') or docs->'documents'->0->>'documentNo' !~ '^CI-[0-9]{6}-000001$' then raise exception 'RW_AR_INVOICE_GL';end if;
 if has_table_privilege('authenticated','public.rw_ar_posting_candidate','select') or has_function_privilege('anon','public.rw_ar_collection_save_candidate(uuid,uuid,uuid,uuid,uuid,text,date)','execute') then raise exception 'RW_AR_DOCUMENT_ACL';end if;
 if not(ar @> '{"duplicate":false,"receivable":{"principalMinor":100152,"paidMinor":0,"outstandingMinor":100152,"termDays":30,"status":"open"}}') or (ar->'receivable'->>'dueOn')::date<>(clock_timestamp() at time zone 'Asia/Bangkok')::date+30 then raise exception 'RW_AR_ISSUE';end if;
 if not(public.rw_credit_fulfill_candidate(t,b,a,q2,2,'Synthetic delivery') @> '{"duplicate":true}') or (select quantity_on_hand from public.ingredients where id=ingredient)<>12 then raise exception 'RW_CREDIT_FULFILL_REPLAY';end if;
 -- A separate order tests aggregate exposure, not just per-invoice limit.
 perform public.rw_quotation_create_candidate(t,b,a,q3,m,3,'wholesale',policy,1,7,'เครดิต',lines);
 perform public.rw_quotation_accept_candidate(t,b,a,q3,'Synthetic approval 3');
 perform public.rw_quotation_convert_candidate(t,b,a,q3);
 update public.ingredients set quantity_on_hand=60,avg_unit_cost=10 where id=ingredient;
 perform public.rw_order_lifecycle_candidate(t,b,a,q3,'reserve','Synthetic reserve 3');
 begin perform public.rw_credit_fulfill_candidate(t,b,a,q3,2,'Synthetic delivery 3');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CREDIT_LIMIT_EXCEEDED' then raise;end if;end;
 perform public.rw_order_lifecycle_candidate(t,b,a,q3,'release','Synthetic release 3');
 begin update public.rw_ar_period_candidate set locked_at=clock_timestamp() where tenant_id=t and branch_id=b;perform public.rw_receivable_pay_candidate(t,b,a,q2,pay,40000,'transfer','Synthetic transfer 1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AR_PERIOD_CLOSED' then raise;end if;end;
 if exists(select 1 from public.rw_receivable_payment_candidate where request_id=pay) then raise exception 'RW_AR_RECEIPT_ROLLBACK';end if;
 ar:=public.rw_receivable_pay_candidate(t,b,a,q2,pay,40000,'transfer','Synthetic transfer 1');
 if not(public.rw_ar_documents_candidate(t,b,a,q2) @> '{"documents":[{"kind":"RC","amountMinor":40000,"snapshot":{"outstandingAfterMinor":60152},"journalLines":[{"accountRole":"bank","debitMinor":40000,"creditMinor":0},{"accountRole":"receivable","debitMinor":0,"creditMinor":40000}]}]}') then raise exception 'RW_AR_RECEIPT_GL';end if;
 if not(public.rw_ar_statement_candidate(t,b,a,m) @> '{"totalInvoicedMinor":100152,"totalPaidMinor":40000,"outstandingMinor":60152,"entryCount":2}') then raise exception 'RW_AR_STATEMENT';end if;
 perform public.rw_ar_collection_save_candidate(t,b,a,q2,note_id,'Synthetic follow-up',(clock_timestamp() at time zone 'Asia/Bangkok')::date+1);
 if not(public.rw_ar_collection_save_candidate(t,b,a,q2,note_id,'Synthetic follow-up',(clock_timestamp() at time zone 'Asia/Bangkok')::date+1) @> '{"duplicate":true}') then raise exception 'RW_AR_COLLECTION_REPLAY';end if;
 begin perform public.rw_ar_collection_save_candidate(t,b,a,q2,note_id,'Changed note',null);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AR_NOTE_CONFLICT' then raise;end if;end;
 if not(ar @> '{"duplicate":false,"receivable":{"paidMinor":40000,"outstandingMinor":60152,"status":"partial"}}') then raise exception 'RW_AR_PARTIAL';end if;
 if not(public.rw_receivable_pay_candidate(t,b,a,q2,pay,40000,'transfer','Synthetic transfer 1') @> '{"duplicate":true,"receivable":{"paidMinor":40000}}') then raise exception 'RW_AR_PAYMENT_REPLAY';end if;
 begin perform public.rw_receivable_pay_candidate(t,b,a,q2,pay,40001,'transfer','Synthetic transfer 1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AR_PAYMENT_CONFLICT' then raise;end if;end;
 begin perform public.rw_receivable_pay_candidate(t,b,a,q2,pay2,60153,'cash','Synthetic payment 2');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AR_OVERPAYMENT' then raise;end if;end;
 begin perform public.rw_receivable_pay_candidate(t,b,a,q2,pay2,100,'transfer','Synthetic transfer 1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AR_EVIDENCE_DUPLICATE' then raise;end if;end;
 if not(public.rw_credit_account_read_candidate(t,b,a,m) @> '{"outstandingMinor":60152,"availableMinor":89848}') or not(public.rw_ar_aging_candidate(t,b,a) @> '{"outstandingMinor":60152,"openCount":1,"buckets":{"current":{"amountMinor":60152,"count":1}}}') then raise exception 'RW_AR_BALANCE_AGING';end if;
 if (select array_agg(public.rw_ar_age_bucket_candidate(n) order by ord) from unnest(array[-1,0,1,30,31,60,61,90,91]) with ordinality u(n,ord))<>array['current','current','1_30','1_30','31_60','31_60','61_90','61_90','91_plus'] then raise exception 'RW_AR_BUCKETS';end if;
 perform public.rw_credit_account_save_candidate(t,b,a,m,2,0,30,false);
 if not(public.rw_credit_account_read_candidate(t,b,a,m) @> '{"enabled":false,"availableMinor":0,"outstandingMinor":60152}') then raise exception 'RW_AR_DISABLED_BALANCE';end if;
 ar:=public.rw_receivable_pay_candidate(t,b,a,q2,pay2,60152,'cash','Synthetic payment 2');
 if not(ar @> '{"receivable":{"paidMinor":100152,"outstandingMinor":0,"status":"paid"}}') or not(public.rw_ar_aging_candidate(t,b,a) @> '{"outstandingMinor":0,"openCount":0}') then raise exception 'RW_AR_SETTLED';end if;
 if (select count(*) from public.rw_receivable_payment_candidate where quotation_id=q2)<>2 or (select count(*) from public.rw_ar_posting_candidate where quotation_id=q2)<>3 or not(public.rw_ar_statement_candidate(t,b,a,m) @> '{"outstandingMinor":0,"totalInvoicedMinor":100152,"totalPaidMinor":100152,"entryCount":3}') then raise exception 'RW_AR_PAYMENT_COUNT';end if;
 if (select sum((l->>'debitMinor')::numeric-(l->>'creditMinor')::numeric) from public.rw_ar_posting_candidate j cross join lateral jsonb_array_elements(j.journal_lines) l where j.quotation_id=q2 and l->>'accountRole'='receivable')<>0 then raise exception 'RW_AR_GL_RECONCILE';end if;
 begin perform public.rw_ar_collection_save_candidate(t,b,a,q2,'00000000-0000-0000-0000-000000000c28','After settlement',null);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_AR_COLLECTION_CLOSED' then raise;end if;end;
 -- Pending opening valuations must never publish a complete profitability result.
 update public.products set metadata=jsonb_set(metadata,'{rw_opening_valuation_status}','"pending_cost"'::jsonb,true) where id=prod and tenant_id=t and branch_id=b;
 begin perform public.rw_credit_profitability_candidate(t,b,a,current_date,current_date);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_VALUATION_INCOMPLETE' then raise;end if;end;
 begin perform public.rw_executive_sales_candidate(t,b,a,current_date,current_date);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OPENING_VALUATION_INCOMPLETE' then raise;end if;end;
 update public.products set metadata=metadata-'rw_opening_valuation_status' where id=prod and tenant_id=t and branch_id=b;
 -- Profit uses frozen cost, not the cost at report time or money collected.
 update public.ingredients set avg_unit_cost=99 where id=ingredient;
 if not(public.rw_credit_profitability_candidate(t,b,a,(clock_timestamp() at time zone 'Asia/Bangkok')::date,(clock_timestamp() at time zone 'Asia/Bangkok')::date) @> '{"invoiceCount":1,"mismatchCount":0,"grossMinor":"98400","discountMinor":"4800","netMinor":"93600","cogsMinor":"48000","profitMinor":"45600","products":[{"quantity":"48","netMinor":"93600","cogsMinor":"48000","profitMinor":"45600"}]}') then raise exception 'RW_PROFIT_FROZEN_COST';end if;
 if (select count(*) from public.rw_fulfillment_cost_candidate where tenant_id=t and branch_id=b and quotation_id=q2)<>1 then raise exception 'RW_PROFIT_DUPLICATE_COST';end if;
 x:=public.rw_executive_sales_candidate(t,b,a,(clock_timestamp() at time zone 'Asia/Bangkok')::date,(clock_timestamp() at time zone 'Asia/Bangkok')::date);
 if not(x @> jsonb_build_object('branchId',b,'scope','authorized_owner_branches_only','current',jsonb_build_object('netMinor','93600','cogsMinor','48000','profitMinor','45600','invoiceCount',1,'mismatchCount',0),'branches',jsonb_build_array(jsonb_build_object('branchId',b,'netMinor','93600','profitMinor','45600')),'daily',jsonb_build_array(jsonb_build_object('netMinor','93600','profitMinor','45600')))) then raise exception 'RW_EXECUTIVE_REPORT';end if;
 if exists(select 1 from jsonb_array_elements(x->'branches') z where not exists(select 1 from public.user_branch_roles r where r.tenant_id=t and r.branch_id=(z->>'branchId')::uuid and r.user_id=a and r.role='owner')) then raise exception 'RW_EXECUTIVE_BRANCH_SCOPE';end if;
 begin perform public.rw_executive_sales_candidate(t,b,a,current_date,current_date-1);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PROFIT_DATE_INVALID' then raise;end if;end;
 if has_function_privilege('authenticated','public.rw_executive_sales_candidate(uuid,uuid,uuid,date,date)','execute') then raise exception 'RW_EXECUTIVE_ACL';end if;
 if has_function_privilege('authenticated','public.rw_credit_profitability_candidate(uuid,uuid,uuid,date,date)','execute') then raise exception 'RW_PROFIT_ACL';end if;
 if (select count(*) from public.stock_movements)<>stock_count then raise exception 'RW_LEGACY_STOCK_MOVEMENT_CHANGED';end if;
end $test$;
reset role;
select 'RW QUOTATION / AUTHORIZED VIP / VAT / EXACT SALES ORDER CONVERSION / NO STOCK MOVEMENT PASSED (DISPOSABLE)';
select 'RW DOCUMENT NUMBER / ACCEPTANCE / RESERVATION CAPACITY / RELEASE / FULFILLMENT REPLAY PASSED (DISPOSABLE)';
select 'RW CREDIT LIMIT / ATOMIC FULFILLMENT / PARTIAL PAYMENT / EXACT REPLAY / AGING / SETTLEMENT PASSED (DISPOSABLE)';
select 'RW AR INVOICE / RECEIPT / BALANCED GL PROJECTION / CLOSED PERIOD ROLLBACK / STATEMENT / COLLECTION PASSED (DISPOSABLE)';

select 'RW CREDIT COGS / FROZEN PROMOTION NET / PRODUCT PROFIT / GL PROJECTION RECONCILIATION PASSED (DISPOSABLE)';

select 'RW EXECUTIVE DAILY SALES / AUTHORIZED BRANCH COMPARISON / FROZEN COST / REPORT ACL PASSED (DISPOSABLE)';
