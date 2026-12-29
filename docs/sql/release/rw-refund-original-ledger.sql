-- Private refund ledger component, review-only; no external grants.
-- Caller must hold lifecycle locks, consume independent approval and verify actual
-- payment/physical stock return in the SAME transaction. Expected accounts must
-- come from trusted GL mapping, not client input. No independent money/stock writes.
create function app.rw_refund_original_ledger_v1(t uuid,b uuid,req uuid,invoice uuid,journal uuid,expected jsonb)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $inverse$
declare q public.rw_checkout_quotes%rowtype; e public.rw_native_vat_evidence_candidate_v1%rowtype;
 i public.pos_tax_invoices%rowtype; d public.finance_accounting_documents%rowtype; j public.finance_accounting_journals%rowtype;
 cogs numeric; n bigint; distinct_accounts bigint; actual jsonb; reversed jsonb; total numeric; valid_count bigint;
begin
 if t is null or b is null or req is null or invoice is null or journal is null or jsonb_typeof(expected) is distinct from 'array' then raise exception 'RW_REFUND_ORIGINAL_SCOPE';end if;
 select * into q from public.rw_checkout_quotes z where z.tenant_id=t and z.branch_id=b and z.request_id=req for share;
 if not found or q.vat_mode<>'exclusive' or q.vat_minor<=0 or q.discount_minor<>0 then raise exception 'RW_REFUND_ORIGINAL_SCOPE';end if;
 select * into e from public.rw_native_vat_evidence_candidate_v1 z where z.tenant_id=t and z.branch_id=b and z.request_id=req and z.event_kind='sale' for share;
 if not found or e.invoice_id is distinct from invoice or e.order_id is distinct from q.order_id or e.request_hash is distinct from q.request_hash
 or e.net_minor is distinct from q.net_minor or e.vat_minor is distinct from q.vat_minor or e.total_minor is distinct from q.payable_minor or e.actor_id is distinct from q.actor_id or e.source_document_id is not null then raise exception 'RW_REFUND_ORIGINAL_EVIDENCE';end if;
 select * into i from public.pos_tax_invoices z where z.tenant_id=t and z.branch_id=b and z.id=invoice and z.order_id=q.order_id for share;
 if not found or i.status<>'issued' or i.subtotal_before_vat*100 is distinct from q.net_minor::numeric or i.vat_amount*100 is distinct from q.vat_minor::numeric or i.total_amount*100 is distinct from q.payable_minor::numeric or i.vat_rate_pct*100 is distinct from q.rate_bps::numeric then raise exception 'RW_REFUND_ORIGINAL_INVOICE';end if;
 select * into d from public.finance_accounting_documents z where z.tenant_id=t and z.branch_id=b and z.request_key=e.finance_request_key for share;
 if not found or d.posted_journal_id is distinct from journal or d.document_kind<>'sales_invoice' or d.status<>'issued' or d.currency<>'THB' or d.tax_minor is distinct from q.vat_minor or d.amount_minor is distinct from q.payable_minor or d.source_document_id is not null
 or d.prepared_by is distinct from e.accountant_id or d.approved_by is distinct from e.actor_id or d.request_snapshot is distinct from jsonb_build_object('source','rw_native_vat_candidate','tax_state','vat_recorded','kind','sale','requestId',req,'orderId',q.order_id,'requestHash',q.request_hash,'invoiceId',invoice)
 then raise exception 'RW_REFUND_ORIGINAL_DOCUMENT';end if;
 select * into j from public.finance_accounting_journals z where z.tenant_id=t and z.branch_id=b and z.id=journal and z.document_id=d.id for share;
 if not found or j.currency<>'THB' or j.posted_by is distinct from e.actor_id or j.accounting_date is distinct from d.document_date or j.event_type<>'document_issued' then raise exception 'RW_REFUND_ORIGINAL_JOURNAL';end if;
 perform 1 from public.rw_checkout_quote_lines z where z.tenant_id=t and z.branch_id=b and z.request_id=req order by z.product_id for share;
 select count(*),sum(z.cogs_minor) into n,cogs from public.rw_checkout_quote_lines z where z.tenant_id=t and z.branch_id=b and z.request_id=req;
 if n=0 or n<>jsonb_array_length(q.payload) or cogs is null or cogs<=0 then raise exception 'RW_REFUND_ORIGINAL_COGS';end if;
 total:=q.payable_minor+cogs;
 if j.debit_total_minor is distinct from total::bigint or j.credit_total_minor is distinct from total::bigint then raise exception 'RW_REFUND_ORIGINAL_JOURNAL';end if;
 perform 1 from public.finance_accounting_journal_lines z join public.finance_accounting_chart c on c.tenant_id=z.tenant_id and c.id=z.account_id
 where z.tenant_id=t and z.branch_id=b and z.journal_id=journal order by z.line_no for share of z,c;
 select count(*),count(distinct z.account_id),
 jsonb_agg(jsonb_build_object('accountId',z.account_id,'debitMinor',z.debit_minor,'creditMinor',z.credit_minor) order by z.line_no),
 jsonb_agg(jsonb_build_object('accountId',z.account_id,'debitMinor',z.credit_minor,'creditMinor',z.debit_minor) order by z.line_no),
 count(*) filter(where z.currency='THB' and (
  (z.line_no=1 and c.account_type='asset' and z.debit_minor=q.payable_minor and z.credit_minor=0) or
  (z.line_no=2 and c.account_type='income' and z.debit_minor=0 and z.credit_minor=q.net_minor) or
  (z.line_no=3 and c.account_type='liability' and z.debit_minor=0 and z.credit_minor=q.vat_minor) or
  (z.line_no=4 and c.account_type='expense' and z.debit_minor=cogs and z.credit_minor=0) or
  (z.line_no=5 and c.account_type='asset' and z.debit_minor=0 and z.credit_minor=cogs)))
 into n,distinct_accounts,actual,reversed,valid_count
 from public.finance_accounting_journal_lines z join public.finance_accounting_chart c on c.tenant_id=z.tenant_id and c.id=z.account_id
 where z.tenant_id=t and z.branch_id=b and z.journal_id=journal;
 if n<>5 or distinct_accounts<>5 or valid_count<>5 or actual is distinct from expected then raise exception 'RW_REFUND_ORIGINAL_LINES';end if;
 return jsonb_build_object('sourceDocumentId',d.id,'originalJournalId',journal,'refundMinor',q.payable_minor,'cogsMinor',cogs,'inverseLines',reversed);
end $inverse$;
revoke all on function app.rw_refund_original_ledger_v1(uuid,uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
