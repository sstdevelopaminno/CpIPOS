-- Rollback-only proof of multi-line sales posting against existing finance
-- tables and quarantined receipt requests. NOT a production migration.
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
-- Preserve the complete existing predicates, including other RW fixture kinds.
-- Extend only the isolated test schema with a distinct source kind for sales.
do $ddl$ declare old_kind text;old_tax text;
begin
 select pg_get_expr(conbin,conrelid) into strict old_kind from pg_constraint where conrelid='public.finance_accounting_documents'::regclass and conname='finance_accounting_documents_document_kind_check';
 select pg_get_expr(conbin,conrelid) into strict old_tax from pg_constraint where conrelid='public.finance_accounting_documents'::regclass and conname='finance_accounting_documents_tax_minor_check';
 execute 'alter table public.finance_accounting_documents drop constraint finance_accounting_documents_document_kind_check, add constraint finance_accounting_documents_document_kind_check check(('||old_kind||') or document_kind=''rw_pos_sale_test'')';
 execute 'alter table public.finance_accounting_documents drop constraint finance_accounting_documents_tax_minor_check, add constraint finance_accounting_documents_tax_minor_check check(('||old_tax||') or (document_kind=''rw_pos_sale_test'' and tax_minor between 0 and amount_minor))';
end $ddl$;
create table public.rw_sales_post_test_approvals(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 reviewer uuid not null,proposal jsonb not null check(jsonb_typeof(proposal)='object'),
 primary key(tenant_id,branch_id,request_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_checkout_quotes
);
create table public.rw_sales_post_test_links(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,order_id uuid not null unique,
 document_id uuid not null,journal_id uuid not null,proposal jsonb not null,
 primary key(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,document_id),unique(tenant_id,branch_id,journal_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_sales_post_test_approvals,
 foreign key(tenant_id,branch_id,document_id) references public.finance_accounting_documents(tenant_id,branch_id,id),
 foreign key(tenant_id,branch_id,journal_id) references public.finance_accounting_journals(tenant_id,branch_id,id)
);
create table public.rw_print_test_routes(
 tenant_id uuid not null,branch_id uuid not null,route_id uuid not null,printer_id uuid not null,
 paper_width integer not null check(paper_width in(58,80)),copies integer not null check(copies between 1 and 5),
 enabled boolean not null,primary key(tenant_id,branch_id,route_id)
);
create table public.rw_print_test_requests(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,route_id uuid not null,
 copy_key text not null,copy_number integer not null,order_id uuid not null,printer_id uuid not null,
 paper_width integer not null check(paper_width in(58,80)),copy_count integer not null check(copy_count between 1 and 5),
 document_snapshot jsonb not null,source_hash text not null check(source_hash ~ '^[0-9a-f]{64}$'),
 requested_by uuid not null,status text not null default 'held' check(status='held'),
 id uuid not null unique default gen_random_uuid(),created_at timestamptz not null default now(),
 primary key(tenant_id,branch_id,request_id,route_id,copy_key,copy_number),
 foreign key(tenant_id,branch_id,request_id) references public.rw_checkout_quotes,
 check(copy_number between 1 and copy_count),check(copy_key='original' or copy_key ~ '^copy:[0-9a-f-]{36}$')
);
-- All request records are held; no worker, lease, dispatch, or physical ACK.
do $$ declare n text;begin foreach n in array array['rw_sales_post_test_approvals','rw_sales_post_test_links','rw_print_test_routes','rw_print_test_requests'] loop
 execute format('alter table public.%I enable row level security',n);
 execute format('revoke all on public.%I from public,anon,authenticated,service_role',n);
 execute format('grant select on public.%I to service_role',n);
end loop;end $$;
create schema rw_sale_post_test_private;
revoke all on schema rw_sale_post_test_private from public,anon,authenticated,service_role;
grant usage on schema rw_sale_post_test_private to service_role;

-- The caller supplies no amounts/accounts. Owner-seeded approval binds
-- the exact server proposal and reviewer; current accountant is rechecked.
create function rw_sale_post_test_private.post_sale(p_tenant uuid,p_branch uuid,p_actor uuid,p_request uuid)
returns jsonb language plpgsql security definer set search_path='' as $post$
declare j jsonb;q public.rw_checkout_quotes%rowtype;approval public.rw_sales_post_test_approvals%rowtype;
 prior public.rw_sales_post_test_links%rowtype;doc_id uuid;jn_id uuid;day date;total bigint;expected_lines jsonb;actual_lines jsonb;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_checkout_tenant_lock_candidate(p_tenant);
 perform public.finance_accounting_check_actor(p_tenant,p_branch,p_actor);
 j:=public.rw_sales_journal_proposal_candidate(p_tenant,p_branch,p_actor,p_request);
 select * into strict q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 select * into approval from public.rw_sales_post_test_approvals where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found or approval.reviewer<>p_actor or approval.proposal is distinct from j then raise exception 'RW_SALES_POST_APPROVAL_REQUIRED';end if;
 day:=(j->>'accountingDate')::date;total:=public.rw_finance_exact_minor_candidate(j->'debitTotalMinor');
 if total<>public.rw_finance_exact_minor_candidate(j->'creditTotalMinor') then raise exception 'RW_SALES_POST_UNBALANCED';end if;
 select jsonb_agg(jsonb_build_array((x->>'accountId')::uuid,x->>'currency',public.rw_finance_exact_minor_candidate(x->'debitMinor'),public.rw_finance_exact_minor_candidate(x->'creditMinor')) order by ord)
 into expected_lines from jsonb_array_elements(j->'lines') with ordinality as z(x,ord);
 select * into prior from public.rw_sales_post_test_links where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if found then
  select jsonb_agg(jsonb_build_array(account_id,currency,debit_minor,credit_minor) order by line_no) into actual_lines
  from public.finance_accounting_journal_lines where tenant_id=p_tenant and branch_id=p_branch and journal_id=prior.journal_id;
  if prior.order_id<>q.order_id or prior.proposal is distinct from j or actual_lines is distinct from expected_lines
  or not exists(select 1 from public.finance_accounting_documents d join public.finance_accounting_journals h on h.tenant_id=d.tenant_id and h.branch_id=d.branch_id and h.document_id=d.id
  where d.tenant_id=p_tenant and d.branch_id=p_branch and d.id=prior.document_id and d.posted_journal_id=prior.journal_id and d.request_key=q.order_id
  and d.document_kind='rw_pos_sale_test' and d.request_snapshot=j and d.amount_minor=q.payable_minor and d.tax_minor=q.vat_minor and d.status='issued'
  and h.id=prior.journal_id and h.posting_key=j->>'postingKey' and h.accounting_date=day and h.currency='THB' and h.debit_total_minor=total and h.credit_total_minor=total)
  then raise exception 'RW_SALES_POST_REPLAY_CONFLICT';end if;
  return jsonb_build_object('journalId',prior.journal_id,'duplicate',true,'synthetic',true);
 end if;
 -- Do not use other_income, a zero-tax workaround or legal tax numbering.
 insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
 values(p_tenant,p_branch,'rw_pos_sale_test','TEST-RW-GL-'||q.order_id::text,'Synthetic POS sale',day,'THB',q.payable_minor,q.vat_minor,'issued',q.order_id,j,q.actor_id,p_actor,now(),now()) returning id into doc_id;
 insert into public.finance_accounting_document_lines(tenant_id,branch_id,document_id,line_no,description,quantity,unit_minor,line_minor)
 values(p_tenant,p_branch,doc_id,1,'Synthetic committed sale total',1,q.payable_minor,q.payable_minor);
 insert into public.finance_accounting_journals(tenant_id,branch_id,document_id,posting_key,event_type,currency,accounting_date,debit_total_minor,credit_total_minor,posted_by)
 values(p_tenant,p_branch,doc_id,j->>'postingKey','document_issued','THB',day,total,total,p_actor) returning id into jn_id;
 insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor)
 select p_tenant,p_branch,jn_id,ord::int,(x->>'accountId')::uuid,x->>'currency',public.rw_finance_exact_minor_candidate(x->'debitMinor'),public.rw_finance_exact_minor_candidate(x->'creditMinor')
 from jsonb_array_elements(j->'lines') with ordinality z(x,ord);
 select jsonb_agg(jsonb_build_array(account_id,currency,debit_minor,credit_minor) order by line_no) into actual_lines from public.finance_accounting_journal_lines where tenant_id=p_tenant and branch_id=p_branch and journal_id=jn_id;
 if actual_lines is distinct from expected_lines then raise exception 'RW_SALES_POST_LINE_MISMATCH';end if;
 update public.finance_accounting_documents set posted_journal_id=jn_id,version=version+1,updated_at=now() where tenant_id=p_tenant and branch_id=p_branch and id=doc_id;
 insert into public.finance_accounting_document_events(tenant_id,branch_id,document_id,action,old_status,new_status,actor_user_id,event_payload)
 values(p_tenant,p_branch,doc_id,'posted','issued','issued',p_actor,jsonb_build_object('journalId',jn_id,'synthetic',true,'requestId',p_request));
 insert into public.rw_sales_post_test_links values(p_tenant,p_branch,p_request,q.order_id,doc_id,jn_id,j);
 return jsonb_build_object('journalId',jn_id,'duplicate',false,'synthetic',true);
end $post$;

-- One immutable original per configured route/copy, deliberate reprint ID.
-- Never insert into live print_jobs, or infer a physical ACK.
create function rw_sale_post_test_private.hold_receipt(p_tenant uuid,p_branch uuid,p_actor uuid,p_request uuid,p_route uuid,p_copy uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $print$
declare s jsonb;r public.rw_print_test_routes%rowtype;v public.rw_print_test_requests%rowtype;
 k text;h text;ids uuid[]:='{}';n integer;is_duplicate boolean:=true;oid uuid;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_checkout_tenant_lock_candidate(p_tenant);
 perform public.rw_require_procurement_actor_candidate(p_tenant,p_branch,p_actor,false);
 s:=public.rw_foundation_document_candidate(p_tenant,p_branch,p_actor,p_request);oid:=(s->>'orderId')::uuid;
 select * into r from public.rw_print_test_routes where tenant_id=p_tenant and branch_id=p_branch and route_id=p_route and enabled;
 if not found then raise exception 'RW_PRINT_HELD_ROUTE_DENIED';end if;
 k:=case when p_copy is null then 'original' else 'copy:'||p_copy::text end;
 h:=encode(sha256(convert_to(s::text,'UTF8')),'hex');
 if p_copy is not null and not exists(select 1 from public.rw_print_test_requests where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and route_id=p_route and copy_key='original') then raise exception 'RW_PRINT_ORIGINAL_REQUIRED';end if;
 if exists(select 1 from public.rw_print_test_requests x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request and x.route_id=p_route and x.copy_key=k and (x.copy_count<>r.copies or x.printer_id<>r.printer_id or x.paper_width<>r.paper_width or x.order_id<>oid or x.source_hash<>h or x.document_snapshot is distinct from s or x.requested_by<>p_actor)) then raise exception 'RW_PRINT_HELD_REPLAY_CONFLICT';end if;
 for n in 1..r.copies loop
  select * into v from public.rw_print_test_requests where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and route_id=p_route and copy_key=k and copy_number=n;
  if not found then
   insert into public.rw_print_test_requests(tenant_id,branch_id,request_id,route_id,copy_key,copy_number,order_id,printer_id,paper_width,copy_count,document_snapshot,source_hash,requested_by)
   values(p_tenant,p_branch,p_request,p_route,k,n,oid,r.printer_id,r.paper_width,r.copies,s,h,p_actor) returning * into v;
   is_duplicate:=false;
  end if;
  ids:=array_append(ids,v.id);
 end loop;
 return jsonb_build_object('jobIds',to_jsonb(ids),'duplicate',is_duplicate,'status','held','physicalPrint',false,'synthetic',true);
end $print$;
revoke all on function rw_sale_post_test_private.post_sale(uuid,uuid,uuid,uuid),rw_sale_post_test_private.hold_receipt(uuid,uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function rw_sale_post_test_private.post_sale(uuid,uuid,uuid,uuid),rw_sale_post_test_private.hold_receipt(uuid,uuid,uuid,uuid,uuid,uuid) to service_role;

-- RW-only shift reconciliation, not cash drawer count or whole-store report.
create function public.rw_shift_reconciliation_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_shift uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $shift$
declare q record;s jsonb;n bigint:=0;paid bigint:=0;cash bigint:=0;transfer bigint:=0;vat bigint:=0;cogs bigint:=0;posted bigint:=0;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.finance_accounting_check_actor(p_tenant,p_branch,p_actor);
 if not exists(select 1 from public.shifts where id=p_shift and tenant_id=p_tenant and branch_id=p_branch) then raise exception 'RW_SHIFT_SCOPE_DENIED';end if;
 for q in select request_id,order_id from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and shift_id=p_shift loop
  s:=public.rw_foundation_document_candidate(p_tenant,p_branch,p_actor,q.request_id);
  n:=n+1;paid:=paid+public.rw_finance_exact_minor_candidate(s->'paidMinor');
  vat:=vat+public.rw_finance_exact_minor_candidate(s->'fiscal'->'vatMinor');cogs:=cogs+public.rw_finance_exact_minor_candidate(s->'cogsMinor');
  cash:=cash+coalesce((select sum(public.rw_finance_exact_minor_candidate(x->'amountMinor')) from jsonb_array_elements(s->'tender'->'lines') x where x->>'method'='cash'),0);
  transfer:=transfer+coalesce((select sum(public.rw_finance_exact_minor_candidate(x->'amountMinor')) from jsonb_array_elements(s->'tender'->'lines') x where x->>'method'='bank_transfer'),0);
  if exists(select 1 from public.rw_sales_post_test_links l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=q.request_id and l.order_id=q.order_id) then posted:=posted+1;end if;
 end loop;
 if paid<>cash+transfer then raise exception 'RW_SHIFT_TOTAL_MISMATCH';end if;
 return jsonb_build_object('saleCount',n,'paidMinor',paid,'cashMinor',cash,'transferMinor',transfer,'vatMinor',vat,'cogsMinor',cogs,'postedLinkCount',posted,'unpostedCount',n-posted,'synthetic',true,'cashDrawerReconciled',false);
end $shift$;
revoke all on function public.rw_shift_reconciliation_candidate(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_shift_reconciliation_candidate(uuid,uuid,uuid,uuid) to service_role;
