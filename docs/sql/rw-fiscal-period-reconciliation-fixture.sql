-- Private audit only. No API, no business write, no live migration.
-- Reconcile the actual synthetic fiscal writer, not assumed net revenue or cash.
do $$begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
end$$;
create function app.rw_fiscal_reconcile_period_fixture(t uuid,b uuid,p_request uuid,p_vat_account uuid,p_from date,p_to date)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $audit$
declare q public.rw_checkout_quotes%rowtype;s public.rw_vat_ledger_fixture_v1%rowtype;v public.rw_vat_ledger_fixture_v1%rowtype;
 j public.finance_accounting_journals%rowtype;d public.finance_accounting_documents%rowtype;
 sale_doc uuid;refund_row public.rw_vat_refund_fixture_v1%rowtype;
 expected jsonb;actual jsonb;cost numeric;sgn integer;ns numeric:=0;vs numeric:=0;ps numeric:=0;cs numeric:=0;sales integer:=0;refunds integer:=0;events integer:=0;
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 if p_from is null or p_to is null or p_from>p_to or p_to-p_from>366 then raise exception 'RW_FISCAL_REPORT_DATE_INVALID';end if;
 select * into q from public.rw_checkout_quotes where tenant_id=t and branch_id=b and request_id=p_request;
 if not found then raise exception 'RW_FISCAL_REPORT_SOURCE_REQUIRED';end if;
 select * into s from public.rw_vat_ledger_fixture_v1 where tenant_id=t and branch_id=b and request_id=p_request and event_kind='sale';
 if not found then raise exception 'RW_FISCAL_REPORT_SOURCE_REQUIRED';end if;
 select sum(cogs_minor) into cost from public.rw_checkout_quote_lines where tenant_id=t and branch_id=b and request_id=p_request;
 if cost is null or cost<>s.cogs_minor or (s.order_id,s.net_minor,s.vat_minor,s.total_minor,s.rate_bps) is distinct from (q.order_id,q.net_minor,q.vat_minor,q.payable_minor,q.rate_bps) then raise exception 'RW_FISCAL_REPORT_SOURCE_MISMATCH';end if;
 if not exists(select 1 from public.pos_tax_invoices i where i.tenant_id=t and i.branch_id=b and i.id=s.invoice_id and i.order_id=q.order_id and i.status='issued' and i.subtotal_before_vat*100=q.net_minor and i.vat_amount*100=q.vat_minor and i.total_amount*100=q.payable_minor) then raise exception 'RW_FISCAL_REPORT_INVOICE_MISMATCH';end if;
 for v in select * from public.rw_vat_ledger_fixture_v1 where tenant_id=t and branch_id=b and request_id=p_request order by case event_kind when 'sale' then 0 else 1 end loop
  if (v.order_id,v.invoice_id,v.net_minor,v.vat_minor,v.total_minor,v.rate_bps,v.cogs_minor) is distinct from (s.order_id,s.invoice_id,s.net_minor,s.vat_minor,s.total_minor,s.rate_bps,s.cogs_minor) then raise exception 'RW_FISCAL_REPORT_SOURCE_MISMATCH';end if;
  select * into strict j from public.finance_accounting_journals where tenant_id=t and branch_id=b and id=v.journal_id;
  select * into strict d from public.finance_accounting_documents where tenant_id=t and branch_id=b and id=j.document_id;
  if d.posted_journal_id is distinct from j.id or d.amount_minor<>v.total_minor or d.tax_minor<>v.vat_minor or d.document_date<>j.accounting_date or d.status<>'issued' or d.currency<>'THB' or j.currency<>'THB' or j.debit_total_minor<>v.total_minor+v.cogs_minor or j.credit_total_minor<>v.total_minor+v.cogs_minor or d.request_snapshot->>'source' is distinct from 'rw_native_vat_candidate' or d.request_snapshot->>'kind' is distinct from v.event_kind or d.request_snapshot->>'requestId' is distinct from p_request::text or d.request_snapshot->>'orderId' is distinct from q.order_id::text or d.request_snapshot->>'invoiceId' is distinct from s.invoice_id::text or d.request_snapshot->>'requestHash' is distinct from q.request_hash then raise exception 'RW_FISCAL_REPORT_GL_MISMATCH';end if;
  expected:=app.rw_vat_fixture_lines_v1(q,s.cogs_minor,p_vat_account,v.event_kind='full_refund');
  select jsonb_agg(jsonb_build_object('accountId',account_id,'debitMinor',debit_minor,'creditMinor',credit_minor) order by line_no) into actual from public.finance_accounting_journal_lines where tenant_id=t and branch_id=b and journal_id=j.id;
  if actual is distinct from expected then raise exception 'RW_FISCAL_REPORT_GL_MISMATCH';end if;
  if v.event_kind='sale' then
   sale_doc:=d.id;sgn:=1;
   if v.original_journal_id is not null or d.source_document_id is not null then raise exception 'RW_FISCAL_REPORT_ORIGINAL_MISMATCH';end if;
  else
   sgn:=-1;
   select * into strict refund_row from public.rw_vat_refund_fixture_v1 where tenant_id=t and branch_id=b and request_id=p_request;
   if v.original_journal_id is distinct from s.journal_id or d.source_document_id is distinct from sale_doc or refund_row.invoice_id<>s.invoice_id or refund_row.journal_id<>j.id or refund_row.amount_minor<>s.total_minor or refund_row.issued_snapshot->>'refundRecorded' is distinct from 'true' or refund_row.issued_snapshot->>'issued' is distinct from 'false' or not exists(select 1 from public.rw_fiscal_approval_consumption_fixture_v1 c where c.tenant_id=t and c.branch_id=b and c.request_id=p_request and c.refund_id=refund_row.refund_id and c.approval_id::text=refund_row.issued_snapshot->>'approvalId') then raise exception 'RW_FISCAL_REPORT_REFUND_MISMATCH';end if;
  end if;
  if j.accounting_date between p_from and p_to then
   events:=events+1;ns:=ns+sgn*v.net_minor;vs:=vs+sgn*v.vat_minor;ps:=ps+sgn*v.total_minor;cs:=cs+sgn*v.cogs_minor;
   if sgn=1 then sales:=sales+1;else refunds:=refunds+1;end if;
  end if;
 end loop;
 if exists(select 1 from public.rw_vat_refund_fixture_v1 where tenant_id=t and branch_id=b and request_id=p_request) is distinct from exists(select 1 from public.rw_vat_ledger_fixture_v1 where tenant_id=t and branch_id=b and request_id=p_request and event_kind='full_refund') then raise exception 'RW_FISCAL_REPORT_REFUND_MISMATCH';end if;
 return jsonb_build_object('source','synthetic_fiscal_period_reconciliation','physicalCashVerified',false,'fiscalIssued',false,'eventCount',events,'saleCount',sales,'refundCount',refunds,'netMinor',ns::text,'vatMinor',vs::text,'settlementMinor',ps::text,'cogsMinor',cs::text,'grossProfitMinor',(ns-cs)::text);
end $audit$;
revoke all on function app.rw_fiscal_reconcile_period_fixture(uuid,uuid,uuid,uuid,date,date) from public,anon,authenticated,service_role;
