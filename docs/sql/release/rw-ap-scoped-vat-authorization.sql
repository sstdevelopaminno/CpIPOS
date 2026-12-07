-- Review-only AP positive VAT policy for the exact operational writer.
-- No production installation. Preserve Recycling independently. Never use a
-- source label alone as authorization. Supplier-invoice zero-tax gate stays
-- untouched on Primary; this file adds a separate candidate invoice evidence trigger.
-- The operational admission RPC and scoped activation still require independent review.
-- Execute the trigger definition only in the outer test transaction.
create function app.rw_ap_scoped_vat_guard_v1()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public,app as $vat$
declare src uuid; s record; v public.rw_ap_finance_review%rowtype; h text;
begin
 if tg_op='UPDATE' then
  if old.tax_minor>0 and old.request_snapshot->>'source'='rw_ap_verified_v1' then
   if (old.tenant_id,old.branch_id,old.request_key,old.tax_minor,old.amount_minor,old.request_snapshot,old.prepared_by,old.approved_by,old.document_kind,old.document_no,old.document_date,old.due_date,old.counterparty_name,old.currency,old.status,old.source_document_id) is distinct from (new.tenant_id,new.branch_id,new.request_key,new.tax_minor,new.amount_minor,new.request_snapshot,new.prepared_by,new.approved_by,new.document_kind,new.document_no,new.document_date,new.due_date,new.counterparty_name,new.currency,new.status,new.source_document_id) then raise exception 'RW_AP_VAT_IDENTITY_IMMUTABLE';end if;
  end if;
 end if;
 if new.tax_minor=0 then return new;end if;
 -- Keep the existing Recycling exception; unknown/null source fails closed.
 if (new.tax_minor>0 and new.tax_minor<=new.amount_minor and new.request_snapshot->>'source'='recycling' and new.request_snapshot->>'tax_state'='vat_recorded') is true then return new;end if;
 if new.tax_minor<0 or new.request_snapshot->>'source' is distinct from 'rw_ap_verified_v1' or new.request_snapshot->>'kind' is distinct from 'invoice'
 or new.document_kind<>'supplier_bill' or new.currency<>'THB' or new.status<>'issued' or new.source_document_id is not null or new.tax_minor>=new.amount_minor
 then raise exception 'RW_AP_VAT_SCOPE_DENIED';end if;
 begin
  src:=(new.request_snapshot->>'source_id')::uuid;
 exception when invalid_text_representation then raise exception 'RW_AP_VAT_SCOPE_DENIED';end;
 if src is null or new.request_key is distinct from src then raise exception 'RW_AP_VAT_SCOPE_DENIED';end if;
 select * into strict s from app.rw_ap_verified_source_v1(new.tenant_id,new.branch_id,'invoice',src);
 h:=encode(sha256(convert_to(s.snapshot::text,'UTF8')),'hex');
 select * into v from public.rw_ap_finance_review r where r.tenant_id=new.tenant_id and r.branch_id=new.branch_id and r.event_kind='invoice' and r.source_id=src for share;
 if not found or s.tax<=0 or new.tax_minor is distinct from s.tax or new.amount_minor is distinct from s.amount or new.document_date is distinct from s.day
 or new.due_date is distinct from s.due_day or new.counterparty_name is distinct from s.party or new.prepared_by is distinct from s.actor or new.approved_by is distinct from v.reviewer
 or v.reviewer is distinct from s.vat_reviewer or v.source_actor is distinct from s.actor or v.amount_minor is distinct from s.amount or v.tax_disposition<>'verified_input_vat_candidate'
 or v.evidence_note not like 'RW-VERIFIED:'||h||':%' or new.request_snapshot->>'source_hash' is distinct from h
 then raise exception 'RW_AP_VAT_EVIDENCE_DENIED';end if;
 return new;
end $vat$;
revoke all on function app.rw_ap_scoped_vat_guard_v1() from public,anon,authenticated,service_role;
-- Candidate CHECK expression preserves the positive Recycling branch exactly,
-- but accepts RW only with a matching trigger. Unknown/null must fail.
-- The actual production constraint swap must be separately authorized,
-- preceded by a catalog/data preflight and tested against all shared modes.
create trigger rw_ap_scoped_vat_guard_v1 before insert or update on public.finance_accounting_documents
for each row
execute function app.rw_ap_scoped_vat_guard_v1();

-- Supplier admission is independently gated; a GL trigger cannot authorize an
-- invoice row. This is a candidate defense-in-depth trigger, NOT a replacement
-- for verified actor/RPC receipt matching, enrollment, or production CHECK.
create function app.rw_supplier_invoice_vat_guard_v1()
-- Trigger-only privileged lock: the writer must not gain UPDATE on evidence.
returns trigger language plpgsql security definer set search_path=pg_catalog as $invoice_vat$
begin
 if tg_op='UPDATE' then
  if (old.tax_minor>0 or new.tax_minor>0) and new is distinct from old then
   raise exception 'RW_SUPPLIER_VAT_IDENTITY_IMMUTABLE';
  end if;
 end if;
 if new.tax_minor=0 then return new;end if;
 if new.tax_minor is null or new.tax_minor<0 or new.net_minor<=0
  or new.net_minor::numeric+new.tax_minor>99999999999999
  or new.currency is distinct from 'THB'
  or new.status is distinct from 'matched_pending_finance'
  or not (new.request_snapshot @> jsonb_build_object('order',new.order_id,'number',new.invoice_no,'date',new.invoice_date,'net',new.net_minor,'tax',new.tax_minor)) is true
 then raise exception 'RW_SUPPLIER_VAT_SCOPE_DENIED';end if;
 perform 1 from public.rw_purchase_orders h join public.rw_input_vat_evidence_candidate e
  on e.tenant_id=h.tenant_id and e.branch_id=h.branch_id and e.supplier_id=h.supplier_id
 where h.tenant_id=new.tenant_id and h.branch_id=new.branch_id and h.id=new.order_id
  and h.supplier_id=new.supplier_id and h.status='approved' and h.currency='THB'
  and e.invoice_id=new.id and e.invoice_no=new.invoice_no and e.invoice_date=new.invoice_date
  and e.net_minor=new.net_minor and e.tax_minor=new.tax_minor
  and e.reviewer<>new.prepared_by and length(btrim(e.tax_document_ref)) between 12 and 120
 for share of h,e;
 if not found then raise exception 'RW_SUPPLIER_VAT_EVIDENCE_DENIED';end if;
 return new;
end $invoice_vat$;
revoke all on function app.rw_supplier_invoice_vat_guard_v1() from public,anon,authenticated,service_role;
create trigger rw_supplier_invoice_vat_guard_v1 before insert or update on public.rw_supplier_invoices
for each row execute function app.rw_supplier_invoice_vat_guard_v1();
