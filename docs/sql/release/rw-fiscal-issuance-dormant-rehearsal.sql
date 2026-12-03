-- REVIEW ONLY: dormant fiscal issuance schema candidate, tested in rollback
-- clone. No issuer verification, numbering or production grants yet.
do $guard$ begin if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;end $guard$;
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
