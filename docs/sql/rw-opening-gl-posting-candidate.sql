-- Disposable PostgreSQL fixture ONLY. Never apply to a live database.
-- Approved baseline rows are installed by the fixture owner; no runtime API can
-- manufacture them. Production baseline verification/approval is NOT implemented.
do $$begin if current_database() not in ('rw_warehouse_test','rw_opening_concurrency_test') or inet_server_addr() is null
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-opening-gl-disposable-v1' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
create table public.rw_opening_gl_approved_baseline_candidate(
 resolution_request_id uuid primary key,
 tenant_id uuid not null, branch_id uuid not null, product_id uuid not null,
 inventory_account_id uuid not null, offset_account_id uuid not null,
 prior_minor bigint not null check(prior_minor>=0),
 cutover date not null, evidence text not null check(length(btrim(evidence)) between 3 and 120),
 approved_by uuid not null, approved_at timestamptz not null default clock_timestamp(),
 unique(tenant_id,branch_id,product_id),
 foreign key(tenant_id,resolution_request_id) references public.rw_quantity_only_resolutions_v1(tenant_id,request_id),
 foreign key(tenant_id,inventory_account_id) references public.finance_accounting_chart(tenant_id,id),
 foreign key(tenant_id,offset_account_id) references public.finance_accounting_chart(tenant_id,id),
 check(inventory_account_id<>offset_account_id)
);
alter table public.rw_opening_gl_approved_baseline_candidate enable row level security;
revoke all on public.rw_opening_gl_approved_baseline_candidate from public,anon,authenticated,service_role;
create trigger rw_opening_gl_baseline_immutable before update or delete on public.rw_opening_gl_approved_baseline_candidate
for each row execute function public.finance_accounting_forbid_audit_mutation();

-- A zero-difference attestation must consume a dedicated existing canonical
-- journal, not an amount typed by a caller. Fixture-owner approved evidence only.
create table public.rw_opening_gl_zero_source_candidate(
 resolution_request_id uuid primary key references public.rw_opening_gl_approved_baseline_candidate(resolution_request_id),
 tenant_id uuid not null, branch_id uuid not null, journal_id uuid not null unique,
 foreign key(tenant_id,branch_id,journal_id) references public.finance_accounting_journals(tenant_id,branch_id,id)
);
create table public.rw_opening_gl_zero_verified_candidate(
 resolution_request_id uuid primary key references public.rw_opening_gl_zero_source_candidate(resolution_request_id),
 tenant_id uuid not null, branch_id uuid not null, journal_id uuid not null unique,
 verified_by uuid not null, verified_at timestamptz not null default clock_timestamp(),
 foreign key(tenant_id,branch_id,journal_id) references public.finance_accounting_journals(tenant_id,branch_id,id)
);
alter table public.rw_opening_gl_zero_source_candidate enable row level security;
alter table public.rw_opening_gl_zero_verified_candidate enable row level security;
revoke all on public.rw_opening_gl_zero_source_candidate,public.rw_opening_gl_zero_verified_candidate from public,anon,authenticated,service_role;
create trigger rw_opening_zero_source_immutable before update or delete on public.rw_opening_gl_zero_source_candidate
for each row execute function public.finance_accounting_forbid_audit_mutation();
create trigger rw_opening_zero_verified_immutable before update or delete on public.rw_opening_gl_zero_verified_candidate
for each row execute function public.finance_accounting_forbid_audit_mutation();

create function app.rw_opening_gl_match_internal_candidate(
 p_tenant uuid,p_branch uuid,p_actor uuid,p_product uuid,p_inventory uuid,p_offset uuid,
 p_prior_minor bigint,p_cutover date,p_evidence text
) returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $match$
declare
 o public.rw_quantity_only_openings_v1%rowtype;
 z public.rw_quantity_only_resolutions_v1%rowtype;
 expected_minor numeric; delta numeric; amount numeric; matches boolean;
 d public.finance_accounting_documents%rowtype; j public.finance_accounting_journals%rowtype;
 expected_snapshot jsonb; debit_id uuid; credit_id uuid;
begin
 if current_database() not in ('rw_warehouse_test','rw_opening_concurrency_test') or inet_server_addr() is null
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-opening-gl-disposable-v1' then raise exception 'RW_FORBIDDEN';end if;
 perform public.finance_accounting_check_actor(p_tenant,p_branch,p_actor);
 if p_product is null or p_inventory is null or p_offset is null or p_inventory=p_offset
 or p_prior_minor is null or p_prior_minor<0 or p_cutover is null
 or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then raise exception 'RW_OPENING_GL_INPUT';end if;
 if not exists(select 1 from public.finance_accounting_chart where tenant_id=p_tenant and id=p_inventory and account_type='asset')
 or not exists(select 1 from public.finance_accounting_chart where tenant_id=p_tenant and id=p_offset) then raise exception 'RW_OPENING_GL_ACCOUNT_SCOPE';end if;
 select * into o from public.rw_quantity_only_openings_v1 where tenant_id=p_tenant and branch_id=p_branch and product_id=p_product;
 if not found then return jsonb_build_object('matched',false,'status','opening_missing');end if;
 select * into z from public.rw_quantity_only_resolutions_v1 where tenant_id=p_tenant and branch_id=p_branch and product_id=p_product and ingredient_id=o.ingredient_id;
 if not found then return jsonb_build_object('matched',false,'status','pending_cost');end if;
 expected_minor:=o.quantity::numeric*z.unit_cost*100;
 delta:=expected_minor-p_prior_minor;
 -- A zero-difference opening requires a separate verified existing-GL baseline.
 if delta=0 then return jsonb_build_object('matched',false,'status','existing_gl_baseline_required','opening_minor',trunc(expected_minor)::text);end if;
 amount:=abs(delta);
 if amount>99999999999999 then raise exception 'RW_OPENING_GL_AMOUNT';end if;
 debit_id:=case when delta>0 then p_inventory else p_offset end;
 credit_id:=case when delta>0 then p_offset else p_inventory end;
 expected_snapshot:=jsonb_build_object('source','rw_opening','product_id',o.product_id,'opening_request_id',o.request_id,
  'resolution_request_id',z.request_id,'opening_minor',trunc(expected_minor)::text,'prior_minor',p_prior_minor::text,
  'inventory_account_id',p_inventory,'offset_account_id',p_offset,'cutover',p_cutover,'evidence',btrim(p_evidence));
 select * into d from public.finance_accounting_documents
 where tenant_id=p_tenant and branch_id=p_branch and request_key=z.request_id;
 if not found then return jsonb_build_object('matched',false,'status','journal_missing','opening_minor',trunc(expected_minor)::text,'delta_minor',trunc(delta)::text);end if;
 select * into j from public.finance_accounting_journals
 where tenant_id=p_tenant and branch_id=p_branch and id=d.posted_journal_id and document_id=d.id;
 matches:=found and d.document_kind='inventory_opening' and d.status='issued' and d.currency='THB'
  and d.tax_minor=0 and d.amount_minor=amount and d.document_date=p_cutover and d.request_snapshot=expected_snapshot
  and d.prepared_by=o.actor_id and d.approved_by is not null and d.approved_by<>o.actor_id and d.approved_by<>z.actor_id
  and d.approved_at is not null and d.issued_at is not null
  and exists(select 1 from public.user_branch_roles r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.user_id=d.approved_by and r.role::text='accountant')
  and j.posted_by=d.approved_by and j.posting_key='rw-opening/'||z.request_id::text
  and j.event_type='document_issued' and j.currency='THB' and j.accounting_date=p_cutover
  and j.debit_total_minor=amount and j.credit_total_minor=amount
  and (select count(*) from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id)=2
  and exists(select 1 from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id and l.line_no=1 and l.account_id=debit_id and l.currency='THB' and l.debit_minor=amount and l.credit_minor=0)
  and exists(select 1 from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id and l.line_no=2 and l.account_id=credit_id and l.currency='THB' and l.credit_minor=amount and l.debit_minor=0);
 return jsonb_build_object('matched',coalesce(matches,false),'status',case when matches then 'journal_lines_match' else 'journal_mismatch' end,
  'opening_minor',trunc(expected_minor)::text,'delta_minor',trunc(delta)::text);
end $match$;

revoke all on function app.rw_opening_gl_match_internal_candidate(uuid,uuid,uuid,uuid,uuid,uuid,bigint,date,text) from public,anon,authenticated,service_role;

create function public.rw_opening_gl_post_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_resolution uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public set lock_timeout='3s' as $post$
declare
 a public.rw_opening_gl_approved_baseline_candidate%rowtype;
 o public.rw_quantity_only_openings_v1%rowtype;
 z public.rw_quantity_only_resolutions_v1%rowtype;
 result jsonb; snapshot jsonb; delta numeric; amount bigint;
 debit_id uuid; credit_id uuid; doc_id uuid; journal_id_value uuid;
 source_row public.rw_opening_gl_zero_source_candidate%rowtype;
 verified_row public.rw_opening_gl_zero_verified_candidate%rowtype;
begin
 if current_database() not in ('rw_warehouse_test','rw_opening_concurrency_test') or inet_server_addr() is null
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-opening-gl-disposable-v1'
 or current_setting('role',true) is distinct from 'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.finance_accounting_check_actor(p_tenant,p_branch,p_actor);
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'RW_OPENING_ISOLATION_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||p_tenant::text||':'||p_branch::text,0));
 select * into a from public.rw_opening_gl_approved_baseline_candidate
 where tenant_id=p_tenant and branch_id=p_branch and resolution_request_id=p_resolution for share;
 if not found then raise exception 'RW_OPENING_GL_BASELINE_REQUIRED';end if;
 if a.approved_by is distinct from p_actor then raise exception 'RW_OPENING_GL_APPROVER_REQUIRED';end if;
 select * into z from public.rw_quantity_only_resolutions_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_resolution and product_id=a.product_id;
 if not found then raise exception 'RW_OPENING_GL_RESOLUTION_REQUIRED';end if;
 select * into o from public.rw_quantity_only_openings_v1 where tenant_id=p_tenant and branch_id=p_branch and product_id=z.product_id and ingredient_id=z.ingredient_id;
 if not found or p_actor=o.actor_id or p_actor=z.actor_id then raise exception 'RW_OPENING_GL_SEPARATION_REQUIRED';end if;
 result:=app.rw_opening_gl_match_internal_candidate(p_tenant,p_branch,p_actor,o.product_id,a.inventory_account_id,a.offset_account_id,a.prior_minor,a.cutover,a.evidence);
 if result->'matched'='true'::jsonb then
  select posted_journal_id into journal_id_value from public.finance_accounting_documents where tenant_id=p_tenant and branch_id=p_branch and request_key=p_resolution;
  return jsonb_build_object('journal_id',journal_id_value,'duplicate_request',true,'delta_minor',result->>'delta_minor');
 end if;
 -- No new journal when the verified carrying value is already booked.
 -- Only a dedicated prior source with exact scope and allocation is supported;
 -- pooled/partial source journals need a separately reviewed allocation design.
 if result->>'status'='existing_gl_baseline_required' then
  select * into source_row from public.rw_opening_gl_zero_source_candidate
   where resolution_request_id=p_resolution and tenant_id=p_tenant and branch_id=p_branch for share;
  if not found then raise exception 'RW_OPENING_GL_NOT_POSTABLE';end if;
  if exists(select 1 from public.finance_accounting_documents where tenant_id=p_tenant and branch_id=p_branch and request_key=p_resolution)
   then raise exception 'RW_OPENING_GL_ZERO_CONFLICT';end if;
  snapshot:=jsonb_build_object('source','rw_opening_prior','product_id',o.product_id,'opening_request_id',o.request_id,
    'resolution_request_id',z.request_id,'opening_minor',a.prior_minor::text,
    'inventory_account_id',a.inventory_account_id,'offset_account_id',a.offset_account_id,'cutover',a.cutover,'evidence',btrim(a.evidence));
  if not exists(
   select 1 from public.finance_accounting_journals j join public.finance_accounting_documents d
    on d.tenant_id=j.tenant_id and d.branch_id=j.branch_id and d.id=j.document_id and d.posted_journal_id=j.id
   where j.tenant_id=p_tenant and j.branch_id=p_branch and j.id=source_row.journal_id
    and d.document_kind='inventory_opening' and d.status='issued' and d.currency='THB'
    and d.tax_minor=0 and d.amount_minor=a.prior_minor and d.document_date=a.cutover
    and d.request_snapshot=snapshot and d.prepared_by=o.actor_id and d.approved_by=p_actor
    and d.approved_at is not null and d.issued_at is not null
    and j.event_type='document_issued' and j.currency='THB' and j.accounting_date=a.cutover
    and j.posted_by=p_actor and j.posting_key='rw-opening-prior/'||p_resolution::text
    and j.debit_total_minor=a.prior_minor and j.credit_total_minor=a.prior_minor
    and (select count(*) from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id)=2
    and exists(select 1 from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id and l.line_no=1 and l.account_id=a.inventory_account_id and l.currency='THB' and l.debit_minor=a.prior_minor and l.credit_minor=0)
    and exists(select 1 from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=j.id and l.line_no=2 and l.account_id=a.offset_account_id and l.currency='THB' and l.credit_minor=a.prior_minor and l.debit_minor=0))
   then raise exception 'RW_OPENING_GL_ZERO_SOURCE_MISMATCH';end if;
  select * into verified_row from public.rw_opening_gl_zero_verified_candidate where resolution_request_id=p_resolution;
  if found then
   if verified_row.tenant_id<>p_tenant or verified_row.branch_id<>p_branch or verified_row.journal_id<>source_row.journal_id or verified_row.verified_by<>p_actor then raise exception 'RW_OPENING_GL_ZERO_CONFLICT';end if;
   return jsonb_build_object('journal_id',null,'existing_journal_id',source_row.journal_id,'duplicate_request',true,'delta_minor','0','status','existing_gl_verified');
  end if;
  perform 1 from public.finance_accounting_periods where tenant_id=p_tenant and branch_id=p_branch and period_month=date_trunc('month',a.cutover)::date and locked_at is null for update;
  if not found then raise exception 'RW_OPENING_GL_PERIOD_REQUIRED';end if;
  insert into public.rw_opening_gl_zero_verified_candidate(resolution_request_id,tenant_id,branch_id,journal_id,verified_by)
   values(p_resolution,p_tenant,p_branch,source_row.journal_id,p_actor);
  return jsonb_build_object('journal_id',null,'existing_journal_id',source_row.journal_id,'duplicate_request',false,'delta_minor','0','status','existing_gl_verified');
 end if;
 if result->>'status' is distinct from 'journal_missing' then raise exception 'RW_OPENING_GL_NOT_POSTABLE';end if;
 -- Require a real period row and lock it against UPDATE/DELETE until commit.
 perform 1 from public.finance_accounting_periods where tenant_id=p_tenant and branch_id=p_branch
 and period_month=date_trunc('month',a.cutover)::date and locked_at is null for update;
 if not found then raise exception 'RW_OPENING_GL_PERIOD_REQUIRED';end if;
 delta:=(result->>'delta_minor')::numeric;
 amount:=abs(delta)::bigint;
 debit_id:=case when delta>0 then a.inventory_account_id else a.offset_account_id end;
 credit_id:=case when delta>0 then a.offset_account_id else a.inventory_account_id end;
 snapshot:=jsonb_build_object('source','rw_opening','product_id',o.product_id,'opening_request_id',o.request_id,
 'resolution_request_id',z.request_id,'opening_minor',result->>'opening_minor','prior_minor',a.prior_minor::text,
 'inventory_account_id',a.inventory_account_id,'offset_account_id',a.offset_account_id,'cutover',a.cutover,'evidence',btrim(a.evidence));
 insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
 values(p_tenant,p_branch,'inventory_opening','RW-OPEN-'||p_resolution::text,'Inventory opening',a.cutover,'THB',amount,0,'issued',p_resolution,snapshot,o.actor_id,p_actor,a.approved_at,clock_timestamp()) returning id into doc_id;
 insert into public.finance_accounting_document_lines(tenant_id,branch_id,document_id,line_no,description,quantity,unit_minor,line_minor)
 values(p_tenant,p_branch,doc_id,1,'Opening inventory adjustment',1,amount,amount);
 insert into public.finance_accounting_journals(tenant_id,branch_id,document_id,posting_key,event_type,currency,accounting_date,debit_total_minor,credit_total_minor,posted_by)
 values(p_tenant,p_branch,doc_id,'rw-opening/'||p_resolution::text,'document_issued','THB',a.cutover,amount,amount,p_actor) returning id into journal_id_value;
 insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor)
 values(p_tenant,p_branch,journal_id_value,1,debit_id,'THB',amount,0),(p_tenant,p_branch,journal_id_value,2,credit_id,'THB',0,amount);
 update public.finance_accounting_documents set posted_journal_id=journal_id_value,version=version+1,updated_at=clock_timestamp()
 where tenant_id=p_tenant and branch_id=p_branch and id=doc_id;
 insert into public.finance_accounting_document_events(tenant_id,branch_id,document_id,action,old_status,new_status,actor_user_id,event_payload)
 values(p_tenant,p_branch,doc_id,'posted','issued','issued',p_actor,jsonb_build_object('journalId',journal_id_value,'resolutionRequestId',p_resolution));
 result:=app.rw_opening_gl_match_internal_candidate(p_tenant,p_branch,p_actor,o.product_id,a.inventory_account_id,a.offset_account_id,a.prior_minor,a.cutover,a.evidence);
 if result->'matched' is distinct from 'true'::jsonb then raise exception 'RW_OPENING_GL_POSTCONDITION';end if;
 return jsonb_build_object('journal_id',journal_id_value,'duplicate_request',false,'delta_minor',result->>'delta_minor');
end $post$;
revoke all on function public.rw_opening_gl_post_candidate(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rw_opening_gl_post_candidate(uuid,uuid,uuid,uuid) to service_role;
