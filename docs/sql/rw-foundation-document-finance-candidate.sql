-- Disposable-only, no posting, enqueue, payment or legal issuance.
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
-- Accept scale-bearing integral JSON numbers, never round fractional satang.
create function public.rw_finance_exact_minor_candidate(p_value jsonb)
returns bigint language plpgsql immutable security invoker set search_path=pg_catalog as $minor$
declare n numeric;
begin
 if jsonb_typeof(p_value) is distinct from 'number' then raise exception 'RW_FINANCE_INVALID_MINOR';end if;
 n:=(p_value#>>'{}')::numeric;
 if n<0 or n>999999999999 or n<>trunc(n) then raise exception 'RW_FINANCE_INVALID_MINOR';end if;
 return n::bigint;
end $minor$;
revoke all on function public.rw_finance_exact_minor_candidate(jsonb) from public,anon,authenticated;
grant execute on function public.rw_finance_exact_minor_candidate(jsonb) to service_role;
create table public.rw_finance_sales_test_mapping(
 tenant_id uuid not null,branch_id uuid not null,
 cash_account uuid not null,clearing_account uuid not null,revenue_account uuid not null,
 vat_account uuid not null,cogs_account uuid not null,inventory_account uuid not null,
 primary key(tenant_id,branch_id)
);
alter table public.rw_finance_sales_test_mapping enable row level security;
revoke all on public.rw_finance_sales_test_mapping from public,anon,authenticated,service_role;
grant select on public.rw_finance_sales_test_mapping to service_role;

-- Read-only projection of the writer foundation; all inputs are server scope.
create function public.rw_foundation_document_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_request uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $fn$
declare q public.rw_checkout_quotes%rowtype;d public.rw_checkout_document_identity%rowtype;t public.rw_checkout_tenders%rowtype;
 o public.orders%rowtype;l public.rw_canonical_test_payment_links%rowtype;c public.rw_canonical_test_quotes%rowtype;
 sums record;f jsonb;payment_lines jsonb;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,false);
 select * into q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found then raise exception 'RW_FOUNDATION_DOCUMENT_NOT_FOUND';end if;
 select * into strict t from public.rw_checkout_tenders where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 select * into strict d from public.rw_checkout_document_identity where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 select * into o from public.orders where id=q.order_id and tenant_id=p_tenant and branch_id=p_branch and status='completed';
 if not found or o.payment_completed_at is null then raise exception 'RW_FOUNDATION_DOCUMENT_UNPAID';end if;
 select * into strict l from public.rw_canonical_test_payment_links where tenant_id=p_tenant and branch_id=p_branch and order_id=o.id;
 select * into strict c from public.rw_canonical_test_quotes where tenant_id=p_tenant and branch_id=p_branch and request_key=o.request_id;
 f:=q.fiscal_snapshot;
 if not public.rw_assert_fiscal_payment_test(p_tenant,p_branch,o.id,l.actor,l.payload->'lines',l.request_key)
 or q.actor_id is distinct from l.actor or q.session_id is distinct from o.pos_session_id or q.actor_id is distinct from o.cashier_user_id
 or q.payload is distinct from c.payload or q.price_mode is distinct from c.price_mode or f is distinct from c.fiscal_snapshot
 or q.payable_minor is distinct from c.total_minor or o.paid_total*100 is distinct from q.payable_minor::numeric
 or q.gross_minor is distinct from (f->>'subtotalMinor')::bigint or q.discount_minor is distinct from (f->>'discountMinor')::bigint
 or q.net_minor is distinct from (f->>'netBeforeTaxMinor')::bigint or q.vat_minor is distinct from (f->>'vatMinor')::bigint
 or t.cash_minor+t.transfer_minor<>q.payable_minor or t.snapshot is distinct from l.payload or o.metadata->'rw_tender_snapshot' is distinct from l.payload
 or t.payment_group_key is distinct from l.request_key or t.cash_minor is distinct from (l.payload->'tender'->>'cash_minor')::bigint
 or t.transfer_minor is distinct from (l.payload->'tender'->>'transfer_minor')::bigint
 or t.received_minor is distinct from (l.payload->>'cashReceivedMinor')::bigint or t.change_minor is distinct from (l.payload->>'changeMinor')::bigint
 or t.tender_hash is distinct from encode(sha256(convert_to(l.payload::text,'UTF8')),'hex')
 or d.identity_hash is distinct from encode(sha256(convert_to(jsonb_build_array(d.seller_snapshot,d.buyer_snapshot,d.item_snapshot)::text,'UTF8')),'hex')
 or (select count(*) from public.payments p where p.tenant_id=p_tenant and p.branch_id=p_branch and p.order_id=o.id)<>jsonb_array_length(l.payload->'lines')
 or exists(select 1 from jsonb_array_elements(l.payload->'lines') x where (select count(*) from public.payments p where p.tenant_id=p_tenant and p.branch_id=p_branch and p.order_id=o.id and p.pos_session_id=q.session_id and p.shift_id=q.shift_id and p.status='paid' and p.request_group_id=l.request_key and p.method::text=x->>'method' and p.amount=(x->>'amount')::numeric and p.reference_no is not distinct from x->>'reference_no')<>1)
 then raise exception 'RW_FOUNDATION_DOCUMENT_RECONCILIATION';end if;
 select count(*) n,sum(gross_minor) gross,sum(line_discount_minor+bill_discount_minor) discount,sum(net_minor) net,sum(vat_minor) vat,sum(payable_minor) payable,sum(cogs_minor) cogs
 into sums from public.rw_checkout_quote_lines where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if sums.n<>jsonb_array_length(q.payload) or sums.gross is distinct from q.gross_minor::numeric or sums.discount is distinct from q.discount_minor::numeric or sums.net is distinct from q.net_minor::numeric or sums.vat is distinct from q.vat_minor::numeric or sums.payable is distinct from q.payable_minor::numeric
 or exists(select 1 from public.rw_checkout_quote_lines v where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_id=p_request and not exists(select 1 from public.rw_canonical_test_quote_lines z where z.tenant_id=p_tenant and z.branch_id=p_branch and z.request_key=c.request_key and z.product_id=v.product_id and z.ingredient_id=v.ingredient_id and z.revision=v.product_revision and z.base_quantity=v.base_quantity and z.unit_minor=v.unit_minor and z.cogs_minor=v.cogs_minor))
 or jsonb_array_length(d.item_snapshot) is distinct from sums.n
 or exists(select 1 from public.rw_checkout_quote_lines v where v.tenant_id=p_tenant and v.branch_id=p_branch and v.request_id=p_request and (select count(*) from jsonb_array_elements(d.item_snapshot) x where x->>'id'=v.product_id::text and x->>'unit'=v.unit and (x->>'quantity')::numeric=v.quantity and (x->>'piecesPerUnit')::numeric=v.pieces_per_unit and (x->>'baseQuantity')::numeric=v.base_quantity and (x->>'unitMinor')::numeric=v.unit_minor and coalesce(btrim(x->>'name'),'')<>'')<>1)
 then raise exception 'RW_FOUNDATION_LINE_RECONCILIATION';end if;
 if t.transfer_minor>0 and not exists(select 1 from public.rw_checkout_transfer_uses u join public.rw_canonical_test_transfer_evidence e on e.id=u.evidence_id join public.rw_canonical_test_transfer_uses z on z.evidence_id=e.id where u.tenant_id=p_tenant and u.branch_id=p_branch and u.request_id=p_request and u.amount_minor=t.transfer_minor and e.tenant_id=p_tenant and e.branch_id=p_branch and e.request_id=p_request and e.amount_minor=t.transfer_minor and e.verification_status='verified' and u.evidence_key_hash=encode(sha256(convert_to(e.provider_reference,'UTF8')),'hex') and z.tenant_id=p_tenant and z.branch_id=p_branch and z.request_key=l.request_key and z.order_id=o.id) then raise exception 'RW_FOUNDATION_EVIDENCE_RECONCILIATION';end if;
 if t.transfer_minor=0 and exists(select 1 from public.rw_checkout_transfer_uses where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request) then raise exception 'RW_FOUNDATION_EVIDENCE_RECONCILIATION';end if;
 if coalesce(btrim(d.seller_snapshot->>'display_name'),'')='' or coalesce(btrim(d.seller_snapshot->>'branch_name'),'')='' or coalesce(btrim(d.seller_snapshot->>'operator'),'')='' then raise exception 'RW_FOUNDATION_DOCUMENT_IDENTITY';end if;
 select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('method',x->>'method','amountMinor',(x->>'amount')::numeric*100,'referenceNo',x->>'reference_no')) order by x->>'method') into payment_lines from jsonb_array_elements(l.payload->'lines') x;
 return jsonb_build_object('tenantId',p_tenant,'branchId',p_branch,'orderId',o.id,'orderNo',o.order_no,'status','completed','paidAtIso',o.payment_completed_at,'priceMode',q.price_mode,
 'storeName',d.seller_snapshot->>'display_name','branchName',d.seller_snapshot->>'branch_name','sellerName',d.seller_snapshot->>'operator','storeAddress',d.seller_snapshot->>'address',
 'items',d.item_snapshot,'fiscal',f,'paidMinor',q.payable_minor,'tender',jsonb_build_object('cashReceivedMinor',t.received_minor,'changeMinor',t.change_minor,'lines',payment_lines),
 'sellerIdentity',d.seller_snapshot,'buyerIdentity',d.buyer_snapshot,'cogsMinor',sums.cogs,'shiftId',q.shift_id,'requestId',p_request,'synthetic',true);
end $fn$;

-- Accountant-only proposal, explicit existing chart mapping, no ledger writes.
-- A bank transfer initially debits clearing, not bank cash until actual payout.
create function public.rw_sales_journal_proposal_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_request uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $fn$
declare q public.rw_checkout_quotes%rowtype;m public.rw_finance_sales_test_mapping%rowtype;s jsonb;day date;lines jsonb;dr bigint;cr bigint;cash bigint;transfer bigint;cogs bigint;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.finance_accounting_check_actor(p_tenant,p_branch,p_actor);
 select * into q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found then raise exception 'RW_FOUNDATION_DOCUMENT_NOT_FOUND';end if;
 if q.actor_id=p_actor then raise exception 'RW_FINANCE_SEPARATION_REQUIRED';end if;
 -- Use original cashier for immutable canonical source validation, separately
 -- verify accountant permission above. No client-provided source actor.
 s:=public.rw_foundation_document_candidate(p_tenant,p_branch,q.actor_id,p_request);
 day:=((s->>'paidAtIso')::timestamptz at time zone 'Asia/Bangkok')::date;
 if exists(select 1 from public.finance_accounting_periods where tenant_id=p_tenant and branch_id=p_branch and period_month=date_trunc('month',day)::date and locked_at is not null) then raise exception 'finance_accounting_period_locked';end if;
 select * into m from public.rw_finance_sales_test_mapping where tenant_id=p_tenant and branch_id=p_branch;
 if not found then raise exception 'RW_FINANCE_MAPPING_REQUIRED';end if;
 if (select count(*) from public.finance_accounting_chart a where a.tenant_id=p_tenant and ((a.id in(m.cash_account,m.clearing_account,m.inventory_account) and a.account_type='asset') or (a.id=m.revenue_account and a.account_type='income') or (a.id=m.vat_account and a.account_type='liability') or (a.id=m.cogs_account and a.account_type='expense')))<>6 then raise exception 'RW_FINANCE_MAPPING_INVALID';end if;
 select coalesce(sum(public.rw_finance_exact_minor_candidate(x->'amountMinor')) filter(where x->>'method'='cash'),0),coalesce(sum(public.rw_finance_exact_minor_candidate(x->'amountMinor')) filter(where x->>'method'='bank_transfer'),0) into cash,transfer from jsonb_array_elements(s->'tender'->'lines') x;
 cogs:=public.rw_finance_exact_minor_candidate(s->'cogsMinor');
 select jsonb_agg(jsonb_build_object('accountId',v.account_id,'debitMinor',v.debit,'creditMinor',v.credit,'currency','THB','role',v.role) order by v.seq),sum(v.debit),sum(v.credit) into lines,dr,cr from (values
 (1,m.cash_account,cash,0::bigint,'cash'),(2,m.clearing_account,transfer,0::bigint,'provider_clearing'),
 (3,m.revenue_account,0::bigint,q.net_minor,'sales_revenue'),(4,m.vat_account,0::bigint,q.vat_minor,'output_vat'),
 (5,m.cogs_account,cogs,0::bigint,'cogs'),(6,m.inventory_account,0::bigint,cogs,'inventory')
 ) v(seq,account_id,debit,credit,role) where v.debit>0 or v.credit>0;
 if dr is distinct from cr or dr is distinct from q.payable_minor+cogs then raise exception 'RW_FINANCE_UNBALANCED';end if;
 return jsonb_build_object('postingKey','rw-sale/'||q.order_id::text,'tenantId',p_tenant,'branchId',p_branch,'orderId',q.order_id,'requestId',p_request,'accountingDate',day,'currency','THB','lines',lines,'debitTotalMinor',dr,'creditTotalMinor',cr,'sourceHash',encode(sha256(convert_to(s::text,'UTF8')),'hex'),'posted',false,'synthetic',true);
end $fn$;
revoke all on function public.rw_foundation_document_candidate(uuid,uuid,uuid,uuid),public.rw_sales_journal_proposal_candidate(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_foundation_document_candidate(uuid,uuid,uuid,uuid),public.rw_sales_journal_proposal_candidate(uuid,uuid,uuid,uuid) to service_role;
