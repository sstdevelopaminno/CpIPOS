-- Review-only fiscal foundation: do not apply to Primary.
-- Existing finance document VAT CHECK, Recycling exception and original invoice
-- registry remain unchanged. No finance writer, numbering or issuance grants.
-- The invoice ID-only FK is NOT enough for activation: exact tenant/branch
-- invoice identity must be enforced in a separately reviewed writer.
-- Both tables are intentionally empty, including privileged inserts.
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
alter table public.rw_native_vat_evidence_candidate_v1 add constraint rw_native_vat_evidence_empty_fence check(false);
create table public.rw_fiscal_issuance_candidate_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 document_id uuid not null,original_invoice_id uuid not null,refund_id uuid not null,
 document_kind text not null check(document_kind='credit_note'),
 document_no text not null check(length(btrim(document_no)) between 1 and 80),
 original_net_minor bigint not null check(original_net_minor>0),
 original_vat_minor bigint not null check(original_vat_minor>0),
 reduction_net_minor bigint not null check(reduction_net_minor=original_net_minor),
 reduction_vat_minor bigint not null check(reduction_vat_minor=original_vat_minor),
 snapshot jsonb not null check(jsonb_typeof(snapshot)='object'),
 snapshot_hash text not null check(snapshot_hash ~ '^[0-9a-f]{64}$'),
 issued_at timestamptz not null,issued_by uuid not null,approved_by uuid not null,
 primary key(tenant_id,branch_id,document_id),
 unique(tenant_id,document_no),unique(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,refund_id),unique(tenant_id,branch_id,original_invoice_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_checkout_quotes(tenant_id,branch_id,request_id) on delete restrict,
 foreign key(original_invoice_id) references public.pos_tax_invoices(id) on delete restrict,
 check(issued_by<>approved_by),
 constraint rw_fiscal_issuance_candidate_empty_fence check(false)
);
alter table public.rw_fiscal_issuance_candidate_v1 enable row level security;
revoke all on public.rw_fiscal_issuance_candidate_v1 from public,anon,authenticated,service_role;
