-- Candidate, not migration. Ledger posting is hard-fenced to disposable PostgreSQL.
begin;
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
alter table public.rw_ap_gl_mapping enable row level security;
alter table public.rw_ap_finance_review enable row level security;
alter table public.rw_ap_gl_links enable row level security;
revoke all on public.rw_ap_gl_mapping,public.rw_ap_finance_review,public.rw_ap_gl_links from public,anon,authenticated,service_role;
grant select,insert on public.rw_ap_gl_mapping,public.rw_ap_finance_review to service_role;
grant select on public.rw_ap_gl_links to service_role;

create function public.rw_ap_configure_mapping_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_inventory uuid,p_grni uuid,p_ap uuid,p_cash uuid,p_bank uuid,p_input_vat uuid default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $mapping$
declare m public.rw_ap_gl_mapping%rowtype;
begin
 perform public.rw_ap_review_candidate(p_tenant,p_branch,p_actor,true,null);
 if (select count(distinct id) from public.finance_accounting_chart where tenant_id=p_tenant and account_type='asset' and id in(p_inventory,p_cash,p_bank))<>3
 or (select count(distinct id) from public.finance_accounting_chart where tenant_id=p_tenant and account_type='liability' and id in(p_grni,p_ap))<>2
 or (p_input_vat is not null and (p_input_vat in(p_inventory,p_cash,p_bank) or not exists(select 1 from public.finance_accounting_chart where tenant_id=p_tenant and id=p_input_vat and account_type='asset')))
 then raise exception 'finance_accounting_rw_mapping_invalid'; end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-ap-map:'||p_tenant::text||':'||p_branch::text,0));
 select * into m from public.rw_ap_gl_mapping where tenant_id=p_tenant and branch_id=p_branch;
 if found then
 if (m.inventory_id,m.grni_id,m.ap_id,m.cash_id,m.bank_id,m.input_vat_id) is distinct from (p_inventory,p_grni,p_ap,p_cash,p_bank,p_input_vat)
 then raise exception 'finance_accounting_rw_mapping_immutable'; end if;
 return jsonb_build_object('configured',true,'idempotent',true);
 end if;
 insert into public.rw_ap_gl_mapping(tenant_id,branch_id,inventory_id,grni_id,ap_id,cash_id,bank_id,input_vat_id,configured_by)
 values(p_tenant,p_branch,p_inventory,p_grni,p_ap,p_cash,p_bank,p_input_vat,p_actor);
 return jsonb_build_object('configured',true,'idempotent',false);
end $mapping$;

-- Source data is authoritative; review note is a human attestation, not tax or bank verification.
create function public.rw_ap_source_candidate(p_tenant uuid,p_branch uuid,p_kind text,p_source uuid)
returns table(amount bigint,actor uuid,event_day date,party text,invoice_id uuid,method text,due_day date)
language sql security invoker set search_path=pg_catalog,public as $source$
 select r.cost_minor,r.actor_id,(r.created_at at time zone 'Asia/Bangkok')::date,h.supplier_name,null::uuid,null::text,null::date
 from public.rw_purchase_receipt_events r join public.rw_purchase_order_lines l on l.tenant_id=r.tenant_id and l.id=r.purchase_line_id
 join public.rw_purchase_orders h on h.tenant_id=l.tenant_id and h.id=l.order_id
 join public.rw_verified_purchase_lines v on v.tenant_id=l.tenant_id and v.id=l.id and v.source_document='rw-po:'||h.id::text
 where p_kind='receipt' and r.tenant_id=p_tenant and h.branch_id=p_branch and r.request_id=p_source and h.status='approved'
 union all
 select i.net_minor+i.tax_minor,i.prepared_by,i.invoice_date,h.supplier_name,i.id,null::text,i.due_date
 from public.rw_supplier_invoices i join public.rw_purchase_orders h on h.tenant_id=i.tenant_id and h.id=i.order_id and h.branch_id=i.branch_id
 where p_kind='invoice' and i.tenant_id=p_tenant and i.branch_id=p_branch and i.id=p_source
 union all
 select a.amount_minor,a.prepared_by,(a.created_at at time zone 'Asia/Bangkok')::date,h.supplier_name,i.id,a.method,null::date
 from public.rw_ap_payment_proposals a join public.rw_supplier_invoices i on i.tenant_id=a.tenant_id and i.id=a.invoice_id
 join public.rw_purchase_orders h on h.tenant_id=i.tenant_id and h.id=i.order_id and h.branch_id=i.branch_id
 where p_kind='payment' and a.tenant_id=p_tenant and i.branch_id=p_branch and a.id=p_source;
$source$;

create function public.rw_ap_approve_review_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_kind text,p_source uuid,p_note text,p_tax_disposition text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $approve$
declare s record; prior public.rw_ap_finance_review%rowtype;
begin
 perform public.rw_ap_review_candidate(p_tenant,p_branch,p_actor,true,null);
 if p_tax_disposition is distinct from (case when p_kind='invoice' and exists(select 1 from public.rw_supplier_invoices i where i.tenant_id=p_tenant and i.branch_id=p_branch and i.id=p_source and i.tax_minor>0) then 'verified_input_vat_candidate' else 'no_vat_candidate' end) then raise exception 'finance_accounting_rw_verified_vat_required'; end if;
 if p_kind is null or p_kind not in ('receipt','invoice','payment') or p_source is null or p_note is null or length(btrim(p_note)) not between 12 and 500
 then raise exception 'finance_accounting_rw_review_invalid'; end if;
 select * into s from public.rw_ap_source_candidate(p_tenant,p_branch,p_kind,p_source);
 if not found or s.amount<=0 then raise exception 'finance_accounting_rw_source_invalid'; end if;
 if s.actor=p_actor then raise exception 'finance_accounting_rw_separation_required'; end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-ap-review:'||p_tenant::text||':'||p_branch::text||':'||p_kind||':'||p_source::text,0));
 select * into prior from public.rw_ap_finance_review where tenant_id=p_tenant and branch_id=p_branch and event_kind=p_kind and source_id=p_source;
 if found then
 if prior.reviewer is distinct from p_actor or prior.evidence_note is distinct from btrim(p_note) or prior.tax_disposition is distinct from p_tax_disposition or prior.amount_minor is distinct from s.amount or prior.source_actor is distinct from s.actor then raise exception 'finance_accounting_rw_review_conflict'; end if;
 return jsonb_build_object('reviewed',true,'idempotent',true,'glPosted',false);
 end if;
 insert into public.rw_ap_finance_review(tenant_id,branch_id,event_kind,source_id,amount_minor,source_actor,reviewer,evidence_note,tax_disposition)
 values(p_tenant,p_branch,p_kind,p_source,s.amount,s.actor,p_actor,btrim(p_note),p_tax_disposition);
 return jsonb_build_object('reviewed',true,'idempotent',false,'glPosted',false);
end $approve$;

-- Privileged writer follows the existing Finance RPC ownership model. This
-- function is deliberately inaccessible outside the disposable CI database.
-- It must not be promoted to a Supabase migration or called from the web API.
create schema rw_ap_test_private;
revoke all on schema rw_ap_test_private from public,anon,authenticated,service_role;
grant usage on schema rw_ap_test_private to service_role;
create function rw_ap_test_private.post_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_kind text,p_source uuid)
returns jsonb language plpgsql security definer set search_path='' as $post$
declare s record; v public.rw_ap_finance_review%rowtype; m public.rw_ap_gl_mapping%rowtype; old_link public.rw_ap_gl_links%rowtype;
 debit_id uuid; credit_id uuid; doc_id uuid; posted_journal uuid; parent_doc uuid; doc_kind text; allocated numeric; expected numeric; input_tax bigint:=0; expected_lines jsonb; actual_lines jsonb;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'finance_accounting_rw_disposable_only'; end if;
 perform public.rw_ap_review_candidate(p_tenant,p_branch,p_actor,true,null);
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('rw-ap-post:'||p_tenant::text||':'||p_branch::text,0));
 -- A replay is authorized by the original independent review, never merely by a link.
 select * into v from public.rw_ap_finance_review where tenant_id=p_tenant and branch_id=p_branch and event_kind=p_kind and source_id=p_source;
 if not found or v.reviewer is distinct from p_actor or v.evidence_note not like 'SYNTHETIC:%' then raise exception 'finance_accounting_rw_review_required'; end if;
 select * into s from public.rw_ap_source_candidate(p_tenant,p_branch,p_kind,p_source);
 if not found or s.amount is distinct from v.amount_minor or s.actor is distinct from v.source_actor or s.actor=p_actor or s.amount<=0
 then raise exception 'finance_accounting_rw_source_invalid'; end if;
 select * into old_link from public.rw_ap_gl_links where tenant_id=p_tenant and branch_id=p_branch and event_kind=p_kind and source_id=p_source;
 if found then
  -- Historical mapping is insert-only; compare exact account/side/amount and
  -- line number, not merely balanced totals. This cannot issue another journal.
  select * into m from public.rw_ap_gl_mapping where tenant_id=p_tenant and branch_id=p_branch;
  if not found then raise exception 'finance_accounting_rw_replay_reconciliation';end if;
  if p_kind='receipt' then debit_id:=m.inventory_id;credit_id:=m.grni_id;doc_kind:='goods_receipt';
  elsif p_kind='invoice' then
   select tax_minor into strict input_tax from public.rw_supplier_invoices where tenant_id=p_tenant and branch_id=p_branch and id=p_source;
   debit_id:=m.grni_id;credit_id:=m.ap_id;doc_kind:='supplier_bill';
   if input_tax>0 and (m.input_vat_id is null or v.tax_disposition<>'verified_input_vat_candidate') then raise exception 'finance_accounting_rw_replay_reconciliation';end if;
  elsif p_kind='payment' then
   debit_id:=m.ap_id;credit_id:=case s.method when 'cash' then m.cash_id when 'bank_transfer' then m.bank_id else null end;doc_kind:='payment_voucher';
   select document_id into parent_doc from public.rw_ap_gl_links where tenant_id=p_tenant and branch_id=p_branch and event_kind='invoice' and source_id=s.invoice_id and accounting_date<=s.event_day;
   if not found then raise exception 'finance_accounting_rw_replay_reconciliation';end if;
  else raise exception 'finance_accounting_rw_replay_reconciliation';end if;
  if debit_id is null or credit_id is null or input_tax<0 or input_tax>=s.amount then raise exception 'finance_accounting_rw_replay_reconciliation';end if;
  expected_lines:=jsonb_build_array(jsonb_build_array(1,debit_id,'THB',s.amount-input_tax,0),jsonb_build_array(2,credit_id,'THB',0,s.amount));
  if input_tax>0 then expected_lines:=expected_lines||jsonb_build_array(jsonb_build_array(3,m.input_vat_id,'THB',input_tax,0));end if;
  select jsonb_agg(jsonb_build_array(l.line_no,l.account_id,l.currency,l.debit_minor,l.credit_minor) order by l.line_no) into actual_lines
   from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=old_link.journal_id;
  if actual_lines is distinct from expected_lines then raise exception 'finance_accounting_rw_replay_reconciliation';end if;
  if p_kind='payment' and ((select count(*) from public.finance_accounting_allocations a where a.tenant_id=p_tenant and a.branch_id=p_branch and a.settlement_document_id=old_link.document_id)<>1 or not exists(select 1 from public.finance_accounting_allocations a where a.tenant_id=p_tenant and a.branch_id=p_branch and a.source_document_id=parent_doc and a.settlement_document_id=old_link.document_id and a.amount_minor=s.amount and a.currency='THB')) then raise exception 'finance_accounting_rw_replay_reconciliation';end if;
  if old_link.amount_minor is distinct from s.amount or old_link.accounting_date is distinct from s.event_day or not exists(
   select 1 from public.finance_accounting_documents d join public.finance_accounting_journals j
    on j.tenant_id=d.tenant_id and j.branch_id=d.branch_id and j.document_id=d.id and j.id=d.posted_journal_id
   where d.tenant_id=p_tenant and d.branch_id=p_branch and d.id=old_link.document_id and j.id=old_link.journal_id
    and d.amount_minor=s.amount and d.tax_minor=input_tax and d.document_kind=doc_kind and d.source_document_id is not distinct from parent_doc and d.currency='THB' and d.status='issued'
    and d.prepared_by=s.actor and d.approved_by=p_actor and j.posted_by=p_actor
    and j.currency='THB' and j.accounting_date=s.event_day and j.debit_total_minor=s.amount and j.credit_total_minor=s.amount
    and d.request_snapshot @> jsonb_build_object('source','rw_ap_synthetic','kind',p_kind,'source_id',p_source)
    and j.posting_key='rw-ap/'||p_kind||'/'||p_source::text
    and (select coalesce(sum(l.debit_minor),0) from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id and l.currency='THB')=s.amount
    and (select coalesce(sum(l.credit_minor),0) from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id and l.currency='THB')=s.amount
  ) then raise exception 'finance_accounting_rw_replay_reconciliation';end if;
  return jsonb_build_object('journalId',old_link.journal_id,'idempotent',true);
 end if;
 select * into m from public.rw_ap_gl_mapping where tenant_id=p_tenant and branch_id=p_branch;
 if not found then raise exception 'finance_accounting_rw_mapping_required'; end if;
 if (select count(*) from public.finance_accounting_chart where tenant_id=p_tenant and account_type='asset' and id in(m.inventory_id,m.cash_id,m.bank_id))<>3
 or (select count(*) from public.finance_accounting_chart where tenant_id=p_tenant and account_type='liability' and id in(m.grni_id,m.ap_id))<>2
 then raise exception 'finance_accounting_rw_mapping_invalid'; end if;
 if exists(select 1 from public.finance_accounting_periods where tenant_id=p_tenant and branch_id=p_branch
 and period_month=pg_catalog.date_trunc('month',s.event_day)::date and locked_at is not null)
 then raise exception 'finance_accounting_period_locked'; end if;
 if p_kind='receipt' then debit_id:=m.inventory_id;credit_id:=m.grni_id;doc_kind:='goods_receipt';
 elsif p_kind='invoice' then
  select coalesce(sum(g.amount_minor),0) into expected from public.rw_supplier_invoice_receipts r
  join public.rw_ap_gl_links g on g.tenant_id=r.tenant_id and g.branch_id=p_branch and g.event_kind='receipt' and g.source_id=r.receipt_request_id
  where r.tenant_id=p_tenant and r.invoice_id=p_source and g.amount_minor=r.net_minor and g.accounting_date<=s.event_day;
  select tax_minor into strict input_tax from public.rw_supplier_invoices where tenant_id=p_tenant and branch_id=p_branch and id=p_source;
  if input_tax>0 and (v.tax_disposition<>'verified_input_vat_candidate' or m.input_vat_id is null or m.input_vat_id in(m.inventory_id,m.cash_id,m.bank_id) or not exists(select 1 from public.finance_accounting_chart where tenant_id=p_tenant and id=m.input_vat_id and account_type='asset')) then raise exception 'finance_accounting_rw_verified_vat_required';end if;
  if expected<>s.amount-input_tax or exists(select 1 from public.rw_supplier_invoice_receipts r where r.tenant_id=p_tenant and r.invoice_id=p_source and not exists(
    select 1 from public.rw_ap_gl_links g where g.tenant_id=r.tenant_id and g.branch_id=p_branch and g.event_kind='receipt' and g.source_id=r.receipt_request_id and g.accounting_date<=s.event_day))
  then raise exception 'finance_accounting_rw_grni_required'; end if;
  debit_id:=m.grni_id;credit_id:=m.ap_id;doc_kind:='supplier_bill';
 elsif p_kind='payment' then
  select document_id into parent_doc from public.rw_ap_gl_links where tenant_id=p_tenant and branch_id=p_branch and event_kind='invoice' and source_id=s.invoice_id and accounting_date<=s.event_day;
  if not found then raise exception 'finance_accounting_rw_ap_required'; end if;
  select coalesce(sum(amount_minor),0) into allocated from public.finance_accounting_allocations where tenant_id=p_tenant and branch_id=p_branch and source_document_id=parent_doc;
  if allocated+s.amount>(select amount_minor from public.finance_accounting_documents where tenant_id=p_tenant and branch_id=p_branch and id=parent_doc) then raise exception 'finance_accounting_rw_overpayment'; end if;
  debit_id:=m.ap_id;credit_id:=case s.method when 'cash' then m.cash_id when 'bank_transfer' then m.bank_id else null end;doc_kind:='payment_voucher';
 else raise exception 'finance_accounting_rw_source_invalid'; end if;
 insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,due_date,currency,amount_minor,tax_minor,status,source_document_id,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
 values(p_tenant,p_branch,doc_kind,'RW-'||p_kind||'-'||p_source::text,s.party,s.event_day,s.due_day,'THB',s.amount,input_tax,'issued',parent_doc,gen_random_uuid(),
 jsonb_build_object('source','rw_ap_synthetic','kind',p_kind,'source_id',p_source),s.actor,p_actor,now(),now()) returning id into doc_id;
 insert into public.finance_accounting_document_lines(tenant_id,branch_id,document_id,line_no,description,quantity,unit_minor,line_minor)
 values(p_tenant,p_branch,doc_id,1,'RW synthetic '||p_kind,1,s.amount,s.amount);
 insert into public.finance_accounting_journals(tenant_id,branch_id,document_id,posting_key,event_type,currency,accounting_date,debit_total_minor,credit_total_minor,posted_by)
 values(p_tenant,p_branch,doc_id,'rw-ap/'||p_kind||'/'||p_source::text,'document_issued','THB',s.event_day,s.amount,s.amount,p_actor) returning id into posted_journal;
 insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor)
 values(p_tenant,p_branch,posted_journal,1,debit_id,'THB',s.amount-input_tax,0),(p_tenant,p_branch,posted_journal,2,credit_id,'THB',0,s.amount);
 if input_tax>0 then insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor) values(p_tenant,p_branch,posted_journal,3,m.input_vat_id,'THB',input_tax,0);end if;
 if parent_doc is not null then insert into public.finance_accounting_allocations(tenant_id,branch_id,source_document_id,settlement_document_id,amount_minor,currency)
 values(p_tenant,p_branch,parent_doc,doc_id,s.amount,'THB'); end if;
 update public.finance_accounting_documents set posted_journal_id=posted_journal,version=version+1,updated_at=now() where id=doc_id and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.finance_accounting_document_events(tenant_id,branch_id,document_id,action,old_status,new_status,actor_user_id,event_payload)
 values(p_tenant,p_branch,doc_id,'posted','issued','issued',p_actor,jsonb_build_object('journalId',posted_journal,'synthetic',true));
 insert into public.rw_ap_gl_links(tenant_id,branch_id,event_kind,source_id,document_id,journal_id,amount_minor,accounting_date)
 values(p_tenant,p_branch,p_kind,p_source,doc_id,posted_journal,s.amount,s.event_day);
 return jsonb_build_object('journalId',posted_journal,'idempotent',false);
end $post$;
revoke all on function rw_ap_test_private.post_candidate(uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function rw_ap_test_private.post_candidate(uuid,uuid,uuid,text,uuid) to service_role;

create function public.rw_ap_finance_report_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_asof date)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $report$
declare queue jsonb; result jsonb;
begin
 queue:=public.rw_ap_review_candidate(p_tenant,p_branch,p_actor,true,null);
 if p_asof is null or p_asof>(now() at time zone 'Asia/Bangkok')::date then raise exception 'finance_accounting_rw_date_invalid'; end if;
 with links as (select * from public.rw_ap_gl_links where tenant_id=p_tenant and branch_id=p_branch and accounting_date<=p_asof),
 aging as (
 select i.id,i.invoice_no,i.due_date,i.net_minor+i.tax_minor-coalesce((select sum(a.amount_minor) from public.rw_ap_payment_proposals a
 join links pl on pl.event_kind='payment' and pl.source_id=a.id where a.tenant_id=p_tenant and a.invoice_id=i.id),0) as outstanding_minor,
 greatest(0,p_asof-i.due_date) as days_overdue
 from public.rw_supplier_invoices i join links l on l.event_kind='invoice' and l.source_id=i.id
 where i.tenant_id=p_tenant and i.branch_id=p_branch
 ), recon as (
 select l.event_kind,l.source_id,l.amount_minor,
 (d.id is not null and d.posted_journal_id=l.journal_id and d.amount_minor=l.amount_minor and j.id is not null and j.document_id=l.document_id and j.debit_total_minor=l.amount_minor and j.credit_total_minor=l.amount_minor
 and (select count(*) from public.finance_accounting_journal_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.journal_id=l.journal_id)=case when l.event_kind='invoice' and d.tax_minor>0 then 3 else 2 end
 and (select sum(x.debit_minor) from public.finance_accounting_journal_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.journal_id=l.journal_id)=l.amount_minor
 and (select sum(x.credit_minor) from public.finance_accounting_journal_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.journal_id=l.journal_id)=l.amount_minor
 ) as matches
 from links l left join public.finance_accounting_documents d on d.tenant_id=p_tenant and d.branch_id=p_branch and d.id=l.document_id
 left join public.finance_accounting_journals j on j.tenant_id=p_tenant and j.branch_id=p_branch and j.id=l.journal_id
 )
 select jsonb_build_object('asOf',p_asof,'queue',queue,'postingEnabled',current_database()='rw_warehouse_test',
 'mapping',(select to_jsonb(m) from public.rw_ap_gl_mapping m where m.tenant_id=p_tenant and m.branch_id=p_branch),
 'reviews',coalesce((select jsonb_agg(to_jsonb(r)) from public.rw_ap_finance_review r where r.tenant_id=p_tenant and r.branch_id=p_branch),'[]'::jsonb),
 'posted_count',(select count(*) from links),'reconciliation_errors',(select count(*) from recon where matches is distinct from true),
 'aging',coalesce((select jsonb_agg(to_jsonb(a) order by a.due_date,a.id) from aging a),'[]'::jsonb),
 'outstanding_minor',coalesce((select sum(outstanding_minor) from aging),0),
 'overdue_minor',coalesce((select sum(outstanding_minor) from aging where days_overdue>0),0))
 into result;
 return result;
end $report$;
revoke all on function public.rw_ap_configure_mapping_candidate(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid),
 public.rw_ap_source_candidate(uuid,uuid,text,uuid),public.rw_ap_approve_review_candidate(uuid,uuid,uuid,text,uuid,text,text),
 public.rw_ap_finance_report_candidate(uuid,uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.rw_ap_configure_mapping_candidate(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid),
 public.rw_ap_source_candidate(uuid,uuid,text,uuid),public.rw_ap_approve_review_candidate(uuid,uuid,uuid,text,uuid,text,text),
 public.rw_ap_finance_report_candidate(uuid,uuid,uuid,date) to service_role;
commit;
