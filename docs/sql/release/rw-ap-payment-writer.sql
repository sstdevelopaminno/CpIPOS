-- Manual bank-statement reconciliation, not a bank API or money transfer.
-- Requires a verified accountant, independently prepared proposal, exact posted
-- supplier invoice and unique bank transaction reference. Private review SQL.
-- No external execution grants or changes to existing production VAT guards.
create table app.rw_ap_bank_evidence_v1(
 tenant_id uuid not null,branch_id uuid not null,proposal_id uuid not null,
 invoice_id uuid not null,amount_minor bigint not null check(amount_minor>0),
 bank_reference text not null check(length(bank_reference) between 8 and 120 and bank_reference=btrim(bank_reference)),
 statement_sha256 text not null check(statement_sha256 ~ '^[0-9a-f]{64}$'),
 settled_on date not null,verified_by uuid not null,prepared_by uuid not null,
 source_hash text not null check(source_hash ~ '^[0-9a-f]{64}$'),
 bank_account_id uuid not null,verified_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,proposal_id),unique(tenant_id,bank_reference),
 foreign key(tenant_id,proposal_id) references public.rw_ap_payment_proposals(tenant_id,id),
 foreign key(tenant_id,invoice_id) references public.rw_supplier_invoices(tenant_id,id),
 foreign key(tenant_id,bank_account_id) references public.finance_accounting_chart(tenant_id,id),
 check(verified_by<>prepared_by)
);
alter table app.rw_ap_bank_evidence_v1 enable row level security;
revoke all on app.rw_ap_bank_evidence_v1 from public,anon,authenticated,service_role;
create trigger rw_ap_bank_evidence_immutable before update or delete on app.rw_ap_bank_evidence_v1 for each row execute function public.finance_accounting_forbid_audit_mutation();

-- Reuse the operational invoice replay verifier, never fabricate original GL.
create function app.rw_ap_bank_source_v1(t uuid,b uuid,src uuid)
returns table(invoice_id uuid,amount bigint,preparer uuid,invoice_day date,party text,parent_doc uuid,bank_id uuid,ap_id uuid,source_hash text)
language plpgsql volatile security invoker set search_path=pg_catalog,public,app as $source$
declare p public.rw_ap_payment_proposals%rowtype; s record; v public.rw_ap_finance_review%rowtype; m public.rw_ap_gl_mapping%rowtype; h text; j uuid; d uuid;
begin
 select pp.* into p from public.rw_ap_payment_proposals pp join public.rw_supplier_invoices i on i.tenant_id=pp.tenant_id and i.id=pp.invoice_id
 where pp.tenant_id=t and i.branch_id=b and pp.id=src and pp.status='pending_finance' and pp.method='bank_transfer' for share of pp,i;
 if not found then raise exception 'RW_AP_BANK_PROPOSAL_REQUIRED';end if;
 select * into strict s from app.rw_ap_verified_source_v1(t,b,'invoice',p.invoice_id);
 h:=encode(sha256(convert_to(s.snapshot::text,'UTF8')),'hex');
 select * into v from public.rw_ap_finance_review r where r.tenant_id=t and r.branch_id=b and r.event_kind='invoice' and r.source_id=p.invoice_id for share;
 if not found or v.amount_minor is distinct from s.amount or v.source_actor is distinct from s.actor or v.reviewer=s.actor or v.evidence_note not like 'RW-VERIFIED:'||h||':%' or v.tax_disposition is distinct from (case when s.tax>0 then 'verified_input_vat_candidate' else 'no_vat_candidate' end) or (s.tax>0 and s.vat_reviewer is distinct from v.reviewer) then raise exception 'RW_AP_ORIGINAL_INVOICE_REQUIRED';end if;
 select * into m from public.rw_ap_gl_mapping g where g.tenant_id=t and g.branch_id=b for share;
 if not found then raise exception 'RW_AP_MAPPING_REQUIRED';end if;
 perform 1 from public.finance_accounting_chart c where c.tenant_id=t and c.id in(m.ap_id,m.bank_id) order by c.id for share;
 if not exists(select 1 from public.finance_accounting_chart c where c.tenant_id=t and c.id=m.ap_id and c.account_type='liability') or not exists(select 1 from public.finance_accounting_chart c where c.tenant_id=t and c.id=m.bank_id and c.account_type='asset') or m.bank_id in(m.cash_id,m.inventory_id) or m.bank_id=m.input_vat_id then raise exception 'RW_AP_MAPPING_INVALID';end if;
 j:=app.rw_ap_verify_posted_v1(t,b,'invoice',p.invoice_id,s.amount,s.day,s.actor,v.reviewer,h,m.grni_id,m.ap_id,s.tax,m.input_vat_id);
 if j is null then raise exception 'RW_AP_ORIGINAL_INVOICE_REQUIRED';end if;
 -- Canonical settlement writer also locks this document before allocation.
 select f.id into d from public.finance_accounting_documents f where f.tenant_id=t and f.branch_id=b and f.posted_journal_id=j and f.status='issued' for update;
 if not found then raise exception 'RW_AP_ORIGINAL_INVOICE_REQUIRED';end if;
 return query select p.invoice_id,p.amount_minor,p.prepared_by,s.day,s.party,d,m.bank_id,m.ap_id,
 encode(sha256(convert_to(jsonb_build_array(p.id,p.invoice_id,p.amount_minor,p.method,p.evidence_ref,p.prepared_by,p.created_at,h,d,m.bank_id,m.ap_id)::text,'UTF8')),'hex');
end $source$;

create function app.rw_ap_attest_bank_core_v1(t uuid,b uuid,a uuid,src uuid,actual_amount bigint,reference text,statement_hash text,settled date)
returns void language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $attest$
declare s record; e app.rw_ap_bank_evidence_v1%rowtype; h text;
begin
 perform public.finance_accounting_check_actor(t,b,a);
 perform pg_advisory_xact_lock(hashtextextended('rw-ap-post:'||t::text||':'||b::text,0));
 select * into strict s from app.rw_ap_bank_source_v1(t,b,src);
 if a=s.preparer or actual_amount is distinct from s.amount or reference is null or length(btrim(reference)) not between 8 and 120 or statement_hash is null or statement_hash !~ '^[0-9a-f]{64}$' or settled is null or settled<s.invoice_day or settled>(clock_timestamp() at time zone 'Asia/Bangkok')::date then raise exception 'RW_AP_BANK_EVIDENCE_INVALID';end if;
 h:=encode(sha256(convert_to(jsonb_build_array(s.source_hash,btrim(reference),statement_hash,settled,actual_amount,a)::text,'UTF8')),'hex');
 select * into e from app.rw_ap_bank_evidence_v1 x where x.tenant_id=t and x.branch_id=b and x.proposal_id=src for share;
 if found then
  if e.source_hash is distinct from h then raise exception 'RW_AP_BANK_EVIDENCE_CONFLICT';end if;
 else
  insert into app.rw_ap_bank_evidence_v1(tenant_id,branch_id,proposal_id,invoice_id,amount_minor,bank_reference,statement_sha256,settled_on,verified_by,prepared_by,source_hash,bank_account_id)
  values(t,b,src,s.invoice_id,s.amount,btrim(reference),statement_hash,settled,a,s.preparer,h,s.bank_id);
 end if;
end $attest$;

create function app.rw_ap_post_bank_core_v1(t uuid,b uuid,a uuid,src uuid)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $post$
declare s record; e app.rw_ap_bank_evidence_v1%rowtype; l public.rw_ap_gl_links%rowtype; d uuid; j uuid; h text; used numeric; original_amount bigint; lines jsonb;
begin
 perform public.finance_accounting_check_actor(t,b,a);
 perform pg_advisory_xact_lock(hashtextextended('rw-ap-post:'||t::text||':'||b::text,0));
 select * into strict s from app.rw_ap_bank_source_v1(t,b,src);
 select * into e from app.rw_ap_bank_evidence_v1 x where x.tenant_id=t and x.branch_id=b and x.proposal_id=src for share;
 if not found or e.verified_by is distinct from a or e.prepared_by is distinct from s.preparer or a=s.preparer or e.invoice_id is distinct from s.invoice_id or e.amount_minor is distinct from s.amount or e.bank_account_id is distinct from s.bank_id then raise exception 'RW_AP_BANK_EVIDENCE_REQUIRED';end if;
 h:=encode(sha256(convert_to(jsonb_build_array(s.source_hash,e.bank_reference,e.statement_sha256,e.settled_on,e.amount_minor,a)::text,'UTF8')),'hex');
 if h is distinct from e.source_hash then raise exception 'RW_AP_BANK_EVIDENCE_CONFLICT';end if;
 select * into l from public.rw_ap_gl_links x where x.tenant_id=t and x.branch_id=b and x.event_kind='payment' and x.source_id=src;
 if found then
  select jsonb_agg(jsonb_build_array(z.line_no,z.account_id,z.currency,z.debit_minor,z.credit_minor) order by z.line_no) into lines from public.finance_accounting_journal_lines z where z.tenant_id=t and z.branch_id=b and z.journal_id=l.journal_id;
  if not exists(select 1 from public.rw_ap_finance_review rv where rv.tenant_id=t and rv.branch_id=b and rv.event_kind='payment' and rv.source_id=src and rv.amount_minor=s.amount and rv.source_actor=s.preparer and rv.reviewer=a and rv.evidence_note='RW-BANK-VERIFIED:'||h and rv.tax_disposition='no_vat_candidate') or l.amount_minor is distinct from s.amount or l.accounting_date is distinct from e.settled_on or lines is distinct from jsonb_build_array(jsonb_build_array(1,s.ap_id,'THB',s.amount,0),jsonb_build_array(2,s.bank_id,'THB',0,s.amount))
  or not exists(select 1 from public.finance_accounting_documents f join public.finance_accounting_journals z on z.tenant_id=f.tenant_id and z.branch_id=f.branch_id and z.document_id=f.id and z.id=f.posted_journal_id
  join public.finance_accounting_allocations al on al.tenant_id=f.tenant_id and al.branch_id=f.branch_id and al.settlement_document_id=f.id
  where f.tenant_id=t and f.branch_id=b and f.id=l.document_id and z.id=l.journal_id and f.status='issued' and f.document_kind='payment_voucher' and f.tax_minor=0 and f.currency='THB' and f.amount_minor=s.amount and f.document_date=e.settled_on and f.source_document_id=s.parent_doc and f.prepared_by=s.preparer and f.approved_by=a
    and f.request_snapshot @> jsonb_build_object('source','rw_ap_bank_verified_v1','proposalId',src,'evidenceHash',h)
    and z.posting_key='rw-ap-bank/'||src::text and z.posted_by=a and z.currency='THB' and z.accounting_date=e.settled_on and z.debit_total_minor=s.amount and z.credit_total_minor=s.amount and al.source_document_id=s.parent_doc and al.amount_minor=s.amount and al.currency='THB')
  then raise exception 'RW_AP_BANK_REPLAY_CONFLICT';end if;
  return jsonb_build_object('journalId',l.journal_id,'idempotent',true);
 end if;
 select amount_minor into strict original_amount from public.finance_accounting_documents where tenant_id=t and branch_id=b and id=s.parent_doc for update;
 select coalesce(sum(amount_minor),0) into used from public.finance_accounting_allocations where tenant_id=t and branch_id=b and source_document_id=s.parent_doc;
 if used+s.amount>original_amount then raise exception 'RW_AP_BANK_OVERALLOCATION';end if;
 perform 1 from public.finance_accounting_periods where tenant_id=t and branch_id=b and period_month=date_trunc('month',e.settled_on)::date and locked_at is null for update;
 if not found then raise exception 'RW_AP_PERIOD_NOT_OPEN';end if;
 insert into public.rw_ap_finance_review(tenant_id,branch_id,event_kind,source_id,amount_minor,source_actor,reviewer,evidence_note,tax_disposition)
 values(t,b,'payment',src,s.amount,s.preparer,a,'RW-BANK-VERIFIED:'||h,'no_vat_candidate');
 insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,source_document_id,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
 values(t,b,'payment_voucher','RW-BANK-'||src::text,s.party,e.settled_on,'THB',s.amount,0,'issued',s.parent_doc,gen_random_uuid(),jsonb_build_object('source','rw_ap_bank_verified_v1','proposalId',src,'evidenceHash',h),s.preparer,a,e.verified_at,clock_timestamp()) returning id into d;
 insert into public.finance_accounting_document_lines(tenant_id,branch_id,document_id,line_no,description,quantity,unit_minor,line_minor) values(t,b,d,1,'Verified bank settlement',1,s.amount,s.amount);
 insert into public.finance_accounting_journals(tenant_id,branch_id,document_id,posting_key,event_type,currency,accounting_date,debit_total_minor,credit_total_minor,posted_by)
 values(t,b,d,'rw-ap-bank/'||src::text,'document_issued','THB',e.settled_on,s.amount,s.amount,a) returning id into j;
 insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor) values(t,b,j,1,s.ap_id,'THB',s.amount,0),(t,b,j,2,s.bank_id,'THB',0,s.amount);
 insert into public.finance_accounting_allocations(tenant_id,branch_id,source_document_id,settlement_document_id,amount_minor,currency) values(t,b,s.parent_doc,d,s.amount,'THB');
 update public.finance_accounting_documents set posted_journal_id=j,version=version+1,updated_at=clock_timestamp() where tenant_id=t and branch_id=b and id=d;
 insert into public.finance_accounting_document_events(tenant_id,branch_id,document_id,action,old_status,new_status,actor_user_id,event_payload) values(t,b,d,'posted','issued','issued',a,jsonb_build_object('journalId',j,'evidenceHash',h));
 insert into public.rw_ap_gl_links(tenant_id,branch_id,event_kind,source_id,document_id,journal_id,amount_minor,accounting_date) values(t,b,'payment',src,d,j,s.amount,e.settled_on);
 -- Verify the committed-shape rows through the same replay branch, before return.
 if (app.rw_ap_post_bank_core_v1(t,b,a,src)->>'journalId')::uuid is distinct from j then raise exception 'RW_AP_BANK_REPLAY_CONFLICT';end if;
 return jsonb_build_object('journalId',j,'idempotent',false);
end $post$;

create function app.rw_ap_attest_bank_verified_v1(t uuid,b uuid,src uuid,actual_amount bigint,reference text,statement_hash text,settled date)
returns void language plpgsql security definer set search_path=pg_catalog as $entry$
begin perform app.rw_ap_attest_bank_core_v1(t,b,app.rw_finance_accountant_identity_v1(t,b),src,actual_amount,reference,statement_hash,settled);end $entry$;
create function app.rw_ap_post_bank_verified_v1(t uuid,b uuid,src uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $entry$
begin return app.rw_ap_post_bank_core_v1(t,b,app.rw_finance_accountant_identity_v1(t,b),src);end $entry$;
revoke all on function app.rw_ap_bank_source_v1(uuid,uuid,uuid),app.rw_ap_attest_bank_core_v1(uuid,uuid,uuid,uuid,bigint,text,text,date),app.rw_ap_post_bank_core_v1(uuid,uuid,uuid,uuid),app.rw_ap_attest_bank_verified_v1(uuid,uuid,uuid,bigint,text,text,date),app.rw_ap_post_bank_verified_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;
