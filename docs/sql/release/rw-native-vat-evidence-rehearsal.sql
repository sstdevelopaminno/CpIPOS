-- RELEASE CANDIDATE REHEARSAL ONLY. Not a deployable migration.
-- Production has a Recycling exception; reconstruct that exact condition in
-- this clone before testing the narrow RW exception.
do $guard$ begin if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;end $guard$;
alter table public.finance_accounting_documents drop constraint finance_accounting_documents_tax_minor_check;
alter table public.finance_accounting_documents add constraint finance_accounting_documents_tax_minor_check
 check(tax_minor=0 or (tax_minor>0 and tax_minor<=amount_minor and request_snapshot->>'source'='recycling' and request_snapshot->>'tax_state'='vat_recorded'));
-- Scoped evidence created only inside the reviewed posting transaction.
create table public.rw_native_vat_evidence_candidate_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 finance_request_key uuid not null,invoice_id uuid not null,event_kind text not null check(event_kind in('sale','full_refund')),
 order_id uuid not null,request_hash text not null check(request_hash ~ '^[0-9a-f]{64}$'),
 net_minor bigint not null check(net_minor>0),vat_minor bigint not null check(vat_minor>0),total_minor bigint not null,
 actor_id uuid not null,accountant_id uuid not null,source_document_id uuid,
 primary key(tenant_id,branch_id,finance_request_key),
 unique(tenant_id,branch_id,request_id,event_kind),
 foreign key(tenant_id,branch_id,request_id) references public.rw_checkout_quotes(tenant_id,branch_id,request_id) on delete restrict,
 foreign key(invoice_id) references public.pos_tax_invoices(id) on delete restrict,
 foreign key(tenant_id,branch_id,source_document_id) references public.finance_accounting_documents(tenant_id,branch_id,id),
 check(total_minor=net_minor+vat_minor),check(actor_id<>accountant_id),
 check((event_kind='sale')=(source_document_id is null))
);
alter table public.rw_native_vat_evidence_candidate_v1 enable row level security;
revoke all on public.rw_native_vat_evidence_candidate_v1 from public,anon,authenticated,service_role;
create trigger rw_native_vat_evidence_immutable before update or delete on public.rw_native_vat_evidence_candidate_v1 for each row execute function public.finance_accounting_forbid_audit_mutation();
-- Keep existing Recycling branch verbatim; only the explicit candidate source
-- can use the additional path, with exact immutable evidence validated by trigger.
alter table public.finance_accounting_documents drop constraint finance_accounting_documents_tax_minor_check;
alter table public.finance_accounting_documents add constraint finance_accounting_documents_tax_minor_check
 check(tax_minor=0 or (tax_minor>0 and tax_minor<=amount_minor and request_snapshot->>'source'='recycling' and request_snapshot->>'tax_state'='vat_recorded') or
 ((tax_minor>0 and tax_minor<=amount_minor and request_snapshot->>'source'='rw_native_vat_candidate' and request_snapshot->>'tax_state'='vat_recorded' and currency='THB') is true));
create function app.rw_native_vat_evidence_guard_candidate_v1() returns trigger language plpgsql security invoker set search_path=pg_catalog,public,app as $f$
declare e public.rw_native_vat_evidence_candidate_v1%rowtype;
begin
 if tg_op='UPDATE' and old.request_snapshot->>'source'='rw_native_vat_candidate' then
  if (new.tenant_id,new.branch_id,new.request_key,new.amount_minor,new.tax_minor,new.currency,new.document_kind,new.source_document_id,new.request_snapshot,new.prepared_by,new.approved_by,new.document_no,new.document_date) is distinct from (old.tenant_id,old.branch_id,old.request_key,old.amount_minor,old.tax_minor,old.currency,old.document_kind,old.source_document_id,old.request_snapshot,old.prepared_by,old.approved_by,old.document_no,old.document_date) then raise exception 'RW_NATIVE_VAT_IMMUTABLE';end if;
 end if;
 if new.request_snapshot->>'source' is distinct from 'rw_native_vat_candidate' then return new;end if;
 select * into e from public.rw_native_vat_evidence_candidate_v1 where tenant_id=new.tenant_id and branch_id=new.branch_id and finance_request_key=new.request_key;
 if not found or new.tax_minor<>e.vat_minor or new.amount_minor<>e.total_minor or new.currency<>'THB' or new.prepared_by<>e.accountant_id or new.approved_by is distinct from e.actor_id or new.source_document_id is distinct from e.source_document_id or new.request_snapshot is distinct from jsonb_build_object('source','rw_native_vat_candidate','tax_state','vat_recorded','kind',e.event_kind,'requestId',e.request_id,'orderId',e.order_id,'requestHash',e.request_hash,'invoiceId',e.invoice_id)
 or new.document_kind<>(case when e.event_kind='sale' then 'sales_invoice' else 'payment_voucher' end)
 or not exists(select 1 from public.rw_checkout_quotes q join public.pos_tax_invoices i on i.tenant_id=q.tenant_id and i.branch_id=q.branch_id and i.order_id=q.order_id where q.tenant_id=e.tenant_id and q.branch_id=e.branch_id and q.request_id=e.request_id and q.order_id=e.order_id and q.request_hash=e.request_hash and q.net_minor=e.net_minor and q.vat_minor=e.vat_minor and q.payable_minor=e.total_minor and q.vat_mode='exclusive' and i.id=e.invoice_id and i.status='issued' and i.subtotal_before_vat*100=e.net_minor and i.vat_amount*100=e.vat_minor and i.total_amount*100=e.total_minor and i.vat_rate_pct*100=q.rate_bps)
 then raise exception 'RW_NATIVE_VAT_EVIDENCE_REQUIRED';end if;
 -- A refund may point only to the posted native sale for this exact quote
 -- and original invoice, never merely to another document in this branch.
 if e.event_kind='full_refund' and not exists(
  select 1 from public.rw_native_vat_evidence_candidate_v1 prior
  join public.finance_accounting_documents d
   on d.tenant_id=prior.tenant_id and d.branch_id=prior.branch_id and d.request_key=prior.finance_request_key
  join public.finance_accounting_journals j
   on j.tenant_id=d.tenant_id and j.branch_id=d.branch_id and j.id=d.posted_journal_id and j.document_id=d.id
  where prior.tenant_id=e.tenant_id and prior.branch_id=e.branch_id
   and prior.request_id=e.request_id and prior.event_kind='sale' and prior.invoice_id=e.invoice_id
   and prior.order_id=e.order_id and prior.request_hash=e.request_hash
   and prior.net_minor=e.net_minor and prior.vat_minor=e.vat_minor and prior.total_minor=e.total_minor
   and d.id=e.source_document_id and d.document_kind='sales_invoice' and d.status='issued'
   and d.currency='THB' and d.amount_minor=e.total_minor and d.tax_minor=e.vat_minor
   and d.request_snapshot->>'source'='rw_native_vat_candidate'
 ) then raise exception 'RW_NATIVE_VAT_REFUND_SOURCE_REQUIRED';end if;
 return new;
end $f$;
create trigger rw_native_vat_evidence_guard_candidate before insert or update on public.finance_accounting_documents for each row execute function app.rw_native_vat_evidence_guard_candidate_v1();
revoke all on function app.rw_native_vat_evidence_guard_candidate_v1() from public,anon,authenticated,service_role;
