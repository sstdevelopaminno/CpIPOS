begin;
-- Review-only fiscal foundation: do not apply to Primary.
-- Existing finance document VAT CHECK, Recycling exception and original invoice
-- registry remain unchanged. No finance writer, numbering or issuance grants.
-- New-table-only trigger binds original invoice to exact quote, tenant,
-- branch, order, issued status and net/VAT/total. Future writer still must
-- verify fiscal approval, payment/refund identity and lock mutable source rows.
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

-- No shared-table DDL; security invoker, not an externally callable writer.
create function app.rw_fiscal_original_identity_guard_v1()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $identity$
declare q public.rw_checkout_quotes%rowtype; i public.pos_tax_invoices%rowtype;
 invoice_key uuid; expected_net bigint; expected_vat bigint;
begin
 select * into q from public.rw_checkout_quotes
 where tenant_id=new.tenant_id and branch_id=new.branch_id and request_id=new.request_id;
 if not found then raise exception 'RW_FISCAL_QUOTE_SCOPE'; end if;
 if tg_table_name='rw_native_vat_evidence_candidate_v1' then
  invoice_key:=new.invoice_id; expected_net:=new.net_minor;expected_vat:=new.vat_minor;
  if new.order_id is distinct from q.order_id or new.request_hash is distinct from q.request_hash or new.total_minor is distinct from q.payable_minor
  then raise exception 'RW_FISCAL_ORDER_IDENTITY';end if;
 elsif tg_table_name='rw_fiscal_issuance_candidate_v1' then
  invoice_key:=new.original_invoice_id;expected_net:=new.original_net_minor;expected_vat:=new.original_vat_minor;
 else raise exception 'RW_FISCAL_GUARD_TARGET';end if;
 select * into i from public.pos_tax_invoices where id=invoice_key and tenant_id=new.tenant_id and branch_id=new.branch_id and order_id=q.order_id and status='issued';
 if not found then raise exception 'RW_FISCAL_INVOICE_SCOPE';end if;
 if expected_net is distinct from q.net_minor or expected_vat is distinct from q.vat_minor
 or i.subtotal_before_vat*100 is distinct from q.net_minor::numeric
 or i.vat_amount*100 is distinct from q.vat_minor::numeric
 or i.total_amount*100 is distinct from q.payable_minor::numeric
 then raise exception 'RW_FISCAL_INVOICE_AMOUNT';end if;
 return new;
end $identity$;
revoke all on function app.rw_fiscal_original_identity_guard_v1() from public,anon,authenticated,service_role;
create trigger rw_fiscal_evidence_identity before insert or update on public.rw_native_vat_evidence_candidate_v1
 for each row execute function app.rw_fiscal_original_identity_guard_v1();
create trigger rw_fiscal_issuance_identity before insert or update on public.rw_fiscal_issuance_candidate_v1
 for each row execute function app.rw_fiscal_original_identity_guard_v1();
commit;
