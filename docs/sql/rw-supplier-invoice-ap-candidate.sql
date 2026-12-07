-- Isolated candidate: matched supplier invoice and AP review queue, not posted GL.
-- No VAT recognition, payment execution or invoice issuance. THB only.
begin;
create table public.rw_supplier_invoices (
 tenant_id uuid not null, id uuid not null, branch_id uuid not null references public.branches(id),
 order_id uuid not null, supplier_id uuid not null, invoice_no text not null check(length(invoice_no) between 1 and 90 and invoice_no=btrim(invoice_no)),
 invoice_date date not null, due_date date not null check(due_date>=invoice_date),
 evidence_ref text not null check(length(evidence_ref) between 8 and 120 and evidence_ref=btrim(evidence_ref)),
 terms text not null check(terms in ('cash','credit')),
 currency text not null check(currency='THB'),
 net_minor bigint not null check(net_minor between 1 and 99999999999999),
 tax_minor bigint not null default 0 check(tax_minor>=0 and net_minor::numeric+tax_minor<=99999999999999),
 status text not null default 'matched_pending_finance' check(status='matched_pending_finance'),
 prepared_by uuid not null, request_snapshot jsonb not null, created_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,supplier_id,invoice_no),
 foreign key(tenant_id,order_id) references public.rw_purchase_orders(tenant_id,id),
 foreign key(tenant_id,supplier_id) references public.rw_suppliers(tenant_id,id),
 check(terms<>'cash' or due_date=invoice_date)
);
create table public.rw_supplier_invoice_receipts (
 tenant_id uuid not null, invoice_id uuid not null, receipt_request_id uuid not null,
 quantity bigint not null check(quantity>0), net_minor bigint not null check(net_minor>=0),
 primary key(tenant_id,receipt_request_id),
 foreign key(tenant_id,invoice_id) references public.rw_supplier_invoices(tenant_id,id),
 foreign key(tenant_id,receipt_request_id) references public.rw_purchase_receipt_events(tenant_id,request_id)
);
create table public.rw_ap_payment_proposals (
 tenant_id uuid not null, id uuid not null, invoice_id uuid not null, amount_minor bigint not null check(amount_minor between 1 and 99999999999999),
 method text not null check(method in ('cash','bank_transfer')),
 evidence_ref text not null check(length(evidence_ref) between 8 and 120 and evidence_ref=btrim(evidence_ref)),
 status text not null default 'pending_finance' check(status='pending_finance'),
 prepared_by uuid not null, created_at timestamptz not null default now(),
 primary key(tenant_id,id), unique(tenant_id,method,evidence_ref),
 foreign key(tenant_id,invoice_id) references public.rw_supplier_invoices(tenant_id,id)
);
alter table public.rw_supplier_invoices enable row level security;
alter table public.rw_supplier_invoice_receipts enable row level security;
alter table public.rw_ap_payment_proposals enable row level security;
revoke all on public.rw_supplier_invoices,public.rw_supplier_invoice_receipts,public.rw_ap_payment_proposals from public,anon,authenticated,service_role;
grant select,insert on public.rw_supplier_invoices,public.rw_supplier_invoice_receipts,public.rw_ap_payment_proposals to service_role;

-- Independent finance attestation of a synthetic supplier tax document.
create table public.rw_input_vat_evidence_candidate(
 tenant_id uuid not null,branch_id uuid not null,invoice_id uuid not null,supplier_id uuid not null,
 invoice_no text not null,invoice_date date not null,net_minor bigint not null check(net_minor>0),tax_minor bigint not null check(tax_minor>0),
 tax_document_ref text not null,reviewer uuid not null,created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,invoice_id),unique(tenant_id,supplier_id,tax_document_ref),
 foreign key(tenant_id,supplier_id) references public.rw_suppliers(tenant_id,id));
alter table public.rw_input_vat_evidence_candidate enable row level security;
revoke all on public.rw_input_vat_evidence_candidate from public,anon,authenticated,service_role;
grant select,insert on public.rw_input_vat_evidence_candidate to service_role;
create function public.rw_attest_input_vat_candidate(t uuid,b uuid,a uuid,i uuid,s uuid,n text,d date,p_net bigint,p_tax bigint,p_ref text)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $f$
begin
 if current_database()<>'rw_warehouse_test' or inet_server_addr() is null then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.finance_accounting_check_actor(t,b,a);
 if i is null or s is null or n is null or length(btrim(n)) not between 1 and 90 or d is null or p_net is null or p_net not between 1 and 99999999999999 or p_tax is null or p_tax<=0 or p_tax<>round(p_net::numeric*700/10000) or p_net::numeric+p_tax>99999999999999 or p_ref is null or p_ref not like 'SYNTHETIC:%' or length(p_ref) not between 12 and 120 then raise exception 'VERIFIED_INPUT_VAT_REQUIRED';end if;
 insert into public.rw_input_vat_evidence_candidate(tenant_id,branch_id,invoice_id,supplier_id,invoice_no,invoice_date,net_minor,tax_minor,tax_document_ref,reviewer)
 values(t,b,i,s,btrim(n),d,p_net,p_tax,p_ref,a) on conflict(tenant_id,branch_id,invoice_id) do nothing;
 if not exists(select 1 from public.rw_input_vat_evidence_candidate x where x.tenant_id=t and x.branch_id=b and x.invoice_id=i and x.supplier_id=s and x.invoice_no=btrim(n) and x.invoice_date=d and x.net_minor=p_net and x.tax_minor=p_tax and x.tax_document_ref=p_ref and x.reviewer=a) then raise exception 'REQUEST_CONFLICT';end if;
end $f$;
revoke all on function public.rw_attest_input_vat_candidate(uuid,uuid,uuid,uuid,uuid,text,date,bigint,bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_attest_input_vat_candidate(uuid,uuid,uuid,uuid,uuid,text,date,bigint,bigint,text) to service_role;
create function public.rw_match_supplier_invoice_candidate(
 p_tenant uuid,p_branch uuid,p_actor uuid,p_id uuid,p_order uuid,p_invoice_no text,p_invoice_date date,p_due_date date,
 p_terms text,p_evidence text,p_receipts uuid[],p_net_minor bigint,p_tax_minor bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $invoice$
declare po public.rw_purchase_orders%rowtype; prior public.rw_supplier_invoices%rowtype;
 signature jsonb; receipt_id uuid; receipt_row record; expected numeric:=0; normalized uuid[];
begin
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,true);
 if p_tax_minor is null or p_tax_minor<0 or (p_tax_minor>0 and (current_database()<>'rw_warehouse_test' or not exists(select 1 from public.rw_input_vat_evidence_candidate v join public.rw_purchase_orders h on h.tenant_id=v.tenant_id and h.supplier_id=v.supplier_id where v.tenant_id=p_tenant and v.branch_id=p_branch and v.invoice_id=p_id and h.id=p_order and h.branch_id=p_branch and v.invoice_no=btrim(p_invoice_no) and v.invoice_date=p_invoice_date and v.net_minor=p_net_minor and v.tax_minor=p_tax_minor and v.reviewer<>p_actor))) then raise exception 'VERIFIED_INPUT_VAT_REQUIRED'; end if;
 if p_id is null or p_order is null or p_invoice_no is null or length(btrim(p_invoice_no)) not between 1 and 90
 or p_invoice_date is null or p_due_date is null or p_due_date<p_invoice_date
 or p_terms is null or p_terms not in ('cash','credit') or (p_terms='cash' and p_due_date<>p_invoice_date)
 or p_evidence is null or length(btrim(p_evidence)) not between 8 and 120
 or p_net_minor is null or p_net_minor not between 1 and 99999999999999
 or coalesce(cardinality(p_receipts),0) not between 1 and 100 or array_position(p_receipts,null) is not null
 then raise exception 'INVALID_SUPPLIER_INVOICE'; end if;
 select array_agg(distinct x order by x) into normalized from unnest(p_receipts) x;
 if cardinality(normalized)<>cardinality(p_receipts) then raise exception 'DUPLICATE_RECEIPT'; end if;
 signature:=jsonb_build_object('order',p_order,'number',btrim(p_invoice_no),'date',p_invoice_date,'due',p_due_date,
 'terms',p_terms,'evidence',btrim(p_evidence),'receipts',normalized,'net',p_net_minor,'tax',p_tax_minor);
 perform pg_advisory_xact_lock(hashtextextended('rw-invoice:'||p_tenant::text||':'||p_id::text,0));
 select * into prior from public.rw_supplier_invoices where tenant_id=p_tenant and id=p_id;
 if found then
 if prior.branch_id<>p_branch or prior.prepared_by<>p_actor or prior.request_snapshot<>signature then raise exception 'REQUEST_CONFLICT'; end if;
 return jsonb_build_object('id',prior.id,'net_minor',prior.net_minor,'status',prior.status);
 end if;
 -- Serialize invoice matching for one approved PO; a receipt can be claimed once.
 select * into po from public.rw_purchase_orders where tenant_id=p_tenant and branch_id=p_branch and id=p_order and status='approved' for update;
 if not found then raise exception 'PURCHASE_ORDER_NOT_FOUND'; end if;
 foreach receipt_id in array normalized loop
  select r.quantity,r.cost_minor into receipt_row from public.rw_purchase_receipt_events r
  join public.rw_purchase_order_lines l on l.tenant_id=r.tenant_id and l.id=r.purchase_line_id
  join public.rw_verified_purchase_lines v on v.tenant_id=l.tenant_id and v.id=l.id and v.source_document='rw-po:'||p_order::text
  where r.tenant_id=p_tenant and l.order_id=p_order and r.request_id=receipt_id;
  if not found then raise exception 'RECEIPT_NOT_MATCHED'; end if;
  if exists(select 1 from public.rw_supplier_invoice_receipts m where m.tenant_id=p_tenant and m.receipt_request_id=receipt_id)
  then raise exception 'RECEIPT_ALREADY_INVOICED'; end if;
  expected:=expected+receipt_row.cost_minor;
 end loop;
 if expected<>p_net_minor then raise exception 'INVOICE_AMOUNT_MISMATCH'; end if;
 insert into public.rw_supplier_invoices(tenant_id,id,branch_id,order_id,supplier_id,invoice_no,invoice_date,due_date,evidence_ref,terms,currency,net_minor,tax_minor,prepared_by,request_snapshot)
 values(p_tenant,p_id,p_branch,p_order,po.supplier_id,btrim(p_invoice_no),p_invoice_date,p_due_date,btrim(p_evidence),p_terms,'THB',p_net_minor,p_tax_minor,p_actor,signature);
 insert into public.rw_supplier_invoice_receipts(tenant_id,invoice_id,receipt_request_id,quantity,net_minor)
 select p_tenant,p_id,r.request_id,r.quantity,r.cost_minor from public.rw_purchase_receipt_events r where r.tenant_id=p_tenant and r.request_id=any(normalized);
 return jsonb_build_object('id',p_id,'net_minor',p_net_minor,'status','matched_pending_finance');
end $invoice$;

create function public.rw_propose_ap_payment_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_id uuid,p_invoice uuid,p_amount bigint,p_method text,p_evidence text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $payment$
declare inv public.rw_supplier_invoices%rowtype; prior public.rw_ap_payment_proposals%rowtype; reserved numeric;
begin
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,true);
 if p_id is null or p_invoice is null or p_amount is null or p_amount not between 1 and 99999999999999
 or p_method is null or p_method not in ('cash','bank_transfer') or p_evidence is null or length(btrim(p_evidence)) not between 8 and 120
 then raise exception 'INVALID_AP_PAYMENT'; end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-ap-payment:'||p_tenant::text||':'||p_id::text,0));
 -- Invoice is immutable. Serialize proposals by tenant/invoice, without UPDATE grants.
 perform pg_advisory_xact_lock(hashtextextended('rw-ap-invoice:'||p_tenant::text||':'||p_invoice::text,0));
 select * into inv from public.rw_supplier_invoices where tenant_id=p_tenant and branch_id=p_branch and id=p_invoice;
 if not found then raise exception 'SUPPLIER_INVOICE_NOT_FOUND'; end if;
 select * into prior from public.rw_ap_payment_proposals where tenant_id=p_tenant and id=p_id;
 if found then
 if prior.invoice_id<>p_invoice or prior.prepared_by<>p_actor or prior.amount_minor<>p_amount or prior.method<>p_method or prior.evidence_ref<>btrim(p_evidence)
 then raise exception 'REQUEST_CONFLICT'; end if;
 return jsonb_build_object('id',prior.id,'status',prior.status);
 end if;
 select coalesce(sum(amount_minor),0) into reserved from public.rw_ap_payment_proposals where tenant_id=p_tenant and invoice_id=p_invoice;
 if reserved+p_amount>inv.net_minor+inv.tax_minor then raise exception 'AP_OVERPAYMENT_PROPOSAL'; end if;
 insert into public.rw_ap_payment_proposals(tenant_id,id,invoice_id,amount_minor,method,evidence_ref,prepared_by)
 values(p_tenant,p_id,p_invoice,p_amount,p_method,btrim(p_evidence),p_actor);
 return jsonb_build_object('id',p_id,'status','pending_finance');
end $payment$;
revoke all on function public.rw_match_supplier_invoice_candidate(uuid,uuid,uuid,uuid,uuid,text,date,date,text,text,uuid[],bigint,bigint),
 public.rw_propose_ap_payment_candidate(uuid,uuid,uuid,uuid,uuid,bigint,text,text) from public,anon,authenticated;
grant execute on function public.rw_match_supplier_invoice_candidate(uuid,uuid,uuid,uuid,uuid,text,date,date,text,text,uuid[],bigint,bigint),
 public.rw_propose_ap_payment_candidate(uuid,uuid,uuid,uuid,uuid,bigint,text,text) to service_role;
commit;
