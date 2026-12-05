begin;
-- Review draft only; NOT a tracked Supabase migration or activation authorization.
-- Additive financial foundation projected from reviewed candidate table DDL.
-- Existing supplier invoices, zero-tax guard, and service write ACL remain unchanged.
-- Run as a single transaction. Every new relation is empty-fenced even for owners.
create table public.rw_input_vat_evidence_candidate(
 tenant_id uuid not null,branch_id uuid not null,invoice_id uuid not null,supplier_id uuid not null,
 invoice_no text not null,invoice_date date not null,net_minor bigint not null check(net_minor>0),tax_minor bigint not null check(tax_minor>0),
 tax_document_ref text not null,reviewer uuid not null,created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,invoice_id),unique(tenant_id,supplier_id,tax_document_ref),
 foreign key(tenant_id,supplier_id) references public.rw_suppliers(tenant_id,id));
create table public.rw_ap_gl_mapping (
 tenant_id uuid not null, branch_id uuid not null references public.branches(id),
 inventory_id uuid not null, grni_id uuid not null, ap_id uuid not null, cash_id uuid not null, bank_id uuid not null,
 input_vat_id uuid, foreign key(tenant_id,input_vat_id) references public.finance_accounting_chart(tenant_id,id),
 configured_by uuid not null, created_at timestamptz not null default now(),
 primary key(tenant_id,branch_id),
 foreign key(tenant_id,inventory_id) references public.finance_accounting_chart(tenant_id,id),
 foreign key(tenant_id,grni_id) references public.finance_accounting_chart(tenant_id,id),
 foreign key(tenant_id,ap_id) references public.finance_accounting_chart(tenant_id,id),
 foreign key(tenant_id,cash_id) references public.finance_accounting_chart(tenant_id,id),
 foreign key(tenant_id,bank_id) references public.finance_accounting_chart(tenant_id,id),
 check(inventory_id<>cash_id and inventory_id<>bank_id and cash_id<>bank_id and grni_id<>ap_id)
);
create table public.rw_ap_finance_review (
 tenant_id uuid not null, branch_id uuid not null, event_kind text not null check(event_kind in ('receipt','invoice','payment')),
 source_id uuid not null, amount_minor bigint not null check(amount_minor>0),
 source_actor uuid not null, reviewer uuid not null check(reviewer<>source_actor),
 evidence_note text not null check(length(btrim(evidence_note)) between 12 and 500),
 tax_disposition text not null check(tax_disposition in ('no_vat_candidate','verified_input_vat_candidate')),
 reviewed_at timestamptz not null default now(),
 primary key(tenant_id,branch_id,event_kind,source_id)
);
create table public.rw_ap_gl_links (
 tenant_id uuid not null, branch_id uuid not null, event_kind text not null, source_id uuid not null,
 document_id uuid not null, journal_id uuid not null, amount_minor bigint not null check(amount_minor>0),
 accounting_date date not null,
 primary key(tenant_id,branch_id,event_kind,source_id),
 unique(tenant_id,branch_id,document_id), unique(tenant_id,branch_id,journal_id),
 foreign key(tenant_id,branch_id,event_kind,source_id) references public.rw_ap_finance_review(tenant_id,branch_id,event_kind,source_id),
 foreign key(tenant_id,branch_id,document_id) references public.finance_accounting_documents(tenant_id,branch_id,id),
 foreign key(tenant_id,branch_id,journal_id) references public.finance_accounting_journals(tenant_id,branch_id,id)
);
alter table public.rw_input_vat_evidence_candidate enable row level security;
revoke all on public.rw_input_vat_evidence_candidate from public,anon,authenticated,service_role;
grant select on public.rw_input_vat_evidence_candidate to service_role;
alter table public.rw_input_vat_evidence_candidate add constraint rw_financial_install_empty_fence check(false);
alter table public.rw_ap_gl_mapping enable row level security;
revoke all on public.rw_ap_gl_mapping from public,anon,authenticated,service_role;
grant select on public.rw_ap_gl_mapping to service_role;
alter table public.rw_ap_gl_mapping add constraint rw_financial_install_empty_fence check(false);
alter table public.rw_ap_finance_review enable row level security;
revoke all on public.rw_ap_finance_review from public,anon,authenticated,service_role;
grant select on public.rw_ap_finance_review to service_role;
alter table public.rw_ap_finance_review add constraint rw_financial_install_empty_fence check(false);
alter table public.rw_ap_gl_links enable row level security;
revoke all on public.rw_ap_gl_links from public,anon,authenticated,service_role;
grant select on public.rw_ap_gl_links to service_role;
alter table public.rw_ap_gl_links add constraint rw_financial_install_empty_fence check(false);
-- No writer, evidence attestation, posting RPC, or activation stage included.
commit;
