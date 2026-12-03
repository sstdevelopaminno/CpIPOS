-- Synthetic credit-note review only: no issued fiscal document or refund.
do $guard$ begin if current_database()<>'rw_cash_auth_test' or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;end $guard$;
create table public.rw_credit_note_review_fixture_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,draft_id uuid not null,invoice_id uuid not null,actor_id uuid not null,session_id uuid not null,
 snapshot jsonb not null,snapshot_hash text not null check(snapshot_hash ~ '^[0-9a-f]{64}$'),created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,draft_id),unique(tenant_id,branch_id,invoice_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_cash_intents_v1 on delete restrict,
 foreign key(invoice_id) references public.pos_tax_invoices(id) on delete restrict
);
alter table public.rw_credit_note_review_fixture_v1 enable row level security;
revoke all on public.rw_credit_note_review_fixture_v1 from public,anon,authenticated,service_role;
create function public.rw_prepare_credit_note_fixture_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_invoice uuid,p_draft uuid)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $draft$
declare s public.pos_sessions%rowtype;q public.rw_checkout_quotes%rowtype;inv public.pos_tax_invoices%rowtype;r public.rw_cash_reversal_review_v1%rowtype;old public.rw_credit_note_review_fixture_v1%rowtype;v jsonb;proposal jsonb;h text;
begin
 if current_database()<>'rw_cash_auth_test' or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 if p_draft is null or p_invoice is null then raise exception 'RW_CREDIT_NOTE_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 if s.role<>'owner' then raise exception 'RW_REVERSAL_OWNER_REQUIRED';end if;
 v:=public.rw_cash_reconcile_atomic_v1(p_tenant,p_branch,p_actor,p_session,p_request);
 if v->>'status' is distinct from 'snapshot_paid' then raise exception 'RW_CREDIT_NOTE_SALE_REQUIRED';end if;
 select * into r from public.rw_cash_reversal_review_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and device_id=s.device_id;
 if not found or r.evidence is distinct from v then raise exception 'RW_CREDIT_NOTE_REVIEW_REQUIRED';end if;
 select * into strict q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if q.vat_mode<>'exclusive' or q.vat_minor<=0 then raise exception 'RW_CREDIT_NOTE_VAT_REQUIRED';end if;
 select * into inv from public.pos_tax_invoices where tenant_id=p_tenant and branch_id=p_branch and id=p_invoice and order_id=q.order_id for share;
 if not found then raise exception 'RW_CREDIT_NOTE_INVOICE_REQUIRED';end if;
 if inv.status<>'issued' or btrim(inv.invoice_no)='' or inv.subtotal_before_vat*100<>q.net_minor or inv.vat_rate_pct*100<>q.rate_bps or inv.vat_amount*100<>q.vat_minor or inv.total_amount*100<>q.payable_minor or inv.recipient_snapshot='{}'::jsonb or inv.receipt_snapshot='{}'::jsonb then raise exception 'RW_CREDIT_NOTE_INVOICE_CONFLICT';end if;
 proposal:=jsonb_build_object('status','credit_note_review_required','requestId',p_request,'draftId',p_draft,'orderId',q.order_id,'originalInvoiceId',inv.id,'originalInvoiceNo',inv.invoice_no,'originalIssuedAt',inv.issued_at,'recipientSnapshot',inv.recipient_snapshot,'originalReceiptSnapshot',inv.receipt_snapshot,'originalNetMinor',q.net_minor,'originalVatMinor',q.vat_minor,'originalTotalMinor',q.payable_minor,'proposedNetReductionMinor',q.net_minor,'proposedVatReductionMinor',q.vat_minor,'proposedRefundMinor',q.payable_minor,'reason',r.reason,'issued',false,'refundRecorded',false,'financePostingAllowed',false);
 h:=encode(sha256(convert_to(proposal::text,'UTF8')),'hex');
 select * into old from public.rw_credit_note_review_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if found then
  if old.snapshot_hash<>h or old.draft_id<>p_draft or old.invoice_id<>p_invoice then raise exception 'RW_CREDIT_NOTE_REPLAY_CONFLICT';end if;
  return proposal||jsonb_build_object('snapshotHash',h,'duplicate',true);
 end if;
 insert into public.rw_credit_note_review_fixture_v1(tenant_id,branch_id,request_id,draft_id,invoice_id,actor_id,session_id,snapshot,snapshot_hash) values(p_tenant,p_branch,p_request,p_draft,p_invoice,p_actor,p_session,proposal,h);
 return proposal||jsonb_build_object('snapshotHash',h,'duplicate',false);
end $draft$;
revoke all on function public.rw_prepare_credit_note_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
