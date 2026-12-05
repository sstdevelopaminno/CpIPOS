-- Synthetic clone only: no tracked migration, privileges, or production execution.
-- Use real Finance V2 schema, but require an explicitly attributed synthetic original.
do $guard$ begin if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if; end $guard$;
create table public.rw_cash_compensation_fixture_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,order_id uuid not null,
 reversal_id uuid not null,original_journal_id uuid not null,reversal_journal_id uuid not null,
 actor_id uuid not null,session_id uuid not null,shift_id uuid not null,plan_hash text not null,
 evidence_ref text not null,refund_minor bigint not null,stock_snapshot jsonb not null,journal_snapshot jsonb not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,reversal_id),
 unique(tenant_id,branch_id,original_journal_id),unique(tenant_id,branch_id,reversal_journal_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_cash_intents_v1 on delete restrict
);
alter table public.rw_cash_compensation_fixture_v1 enable row level security;
revoke all on public.rw_cash_compensation_fixture_v1 from public,anon,authenticated,service_role;

-- Explicit, scoped account mapping. No inference from descriptions or guessed account codes.
create table public.rw_cash_gl_mapping_fixture_v1(
 tenant_id uuid not null,branch_id uuid not null,cash_id uuid not null,revenue_id uuid not null,cogs_id uuid not null,inventory_id uuid not null,
 primary key(tenant_id,branch_id),
 foreign key(tenant_id,cash_id) references public.finance_accounting_chart(tenant_id,id),
 foreign key(tenant_id,revenue_id) references public.finance_accounting_chart(tenant_id,id),
 foreign key(tenant_id,cogs_id) references public.finance_accounting_chart(tenant_id,id),
 foreign key(tenant_id,inventory_id) references public.finance_accounting_chart(tenant_id,id),
 check(cash_id<>inventory_id and cash_id<>revenue_id and cash_id<>cogs_id and revenue_id<>cogs_id and revenue_id<>inventory_id and cogs_id<>inventory_id)
);
alter table public.rw_cash_gl_mapping_fixture_v1 enable row level security;
revoke all on public.rw_cash_gl_mapping_fixture_v1 from public,anon,authenticated,service_role;

create function public.rw_cash_original_gl_fixture_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_journal uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $gl$
declare s public.pos_sessions%rowtype;q public.rw_checkout_quotes%rowtype;j public.finance_accounting_journals%rowtype;d public.finance_accounting_documents%rowtype;m public.rw_cash_gl_mapping_fixture_v1%rowtype;plan jsonb;due bigint;cogs bigint;actual jsonb;expected jsonb;
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 if s.role<>'owner' then raise exception 'RW_REVERSAL_OWNER_REQUIRED';end if;
 plan:=public.rw_cash_compensation_plan_v1(p_tenant,p_branch,p_actor,p_session,p_request);
 due:=(plan->>'refundMinor')::bigint;cogs:=(plan->>'originalCogsMinor')::bigint;
 if cogs<=0 then raise exception 'RW_GL_COST_UNSUPPORTED';end if;
 select * into strict q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 select * into j from public.finance_accounting_journals where tenant_id=p_tenant and branch_id=p_branch and id=p_journal;
 if not found then raise exception 'RW_ORIGINAL_GL_REQUIRED';end if;
 select * into d from public.finance_accounting_documents where tenant_id=p_tenant and branch_id=p_branch and id=j.document_id;
 if not found or d.status<>'issued' or d.document_kind<>'sales_invoice' or d.posted_journal_id is distinct from j.id or d.currency<>'THB' or d.tax_minor<>0 or d.amount_minor<>due
 or d.request_snapshot is distinct from jsonb_build_object('source','synthetic_rw_cash_sale','requestId',p_request,'orderId',q.order_id,'requestHash',q.request_hash)
 or d.approved_by is null or d.approved_by=d.prepared_by or j.posted_by<>d.approved_by
 or j.currency<>'THB' or j.posting_key<>'synthetic-rw-sale/'||p_request::text or j.debit_total_minor<>due+cogs or j.credit_total_minor<>due+cogs
 then raise exception 'RW_ORIGINAL_GL_CONFLICT';end if;
 select * into m from public.rw_cash_gl_mapping_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch;
 if not found or (select count(*) from public.finance_accounting_chart where tenant_id=p_tenant and ((id in(m.cash_id,m.inventory_id) and account_type='asset') or (id=m.revenue_id and account_type='income') or (id=m.cogs_id and account_type='expense')))<>4 then raise exception 'RW_GL_MAPPING_REQUIRED';end if;
 expected:=jsonb_build_array(jsonb_build_object('accountId',m.cash_id,'debitMinor',due,'creditMinor',0),jsonb_build_object('accountId',m.revenue_id,'debitMinor',0,'creditMinor',due),jsonb_build_object('accountId',m.cogs_id,'debitMinor',cogs,'creditMinor',0),jsonb_build_object('accountId',m.inventory_id,'debitMinor',0,'creditMinor',cogs));
 select jsonb_agg(jsonb_build_object('accountId',account_id,'debitMinor',debit_minor,'creditMinor',credit_minor) order by line_no) into actual from public.finance_accounting_journal_lines where tenant_id=p_tenant and branch_id=p_branch and journal_id=j.id and currency='THB';
 if actual is distinct from expected or (select count(*) from public.finance_accounting_journal_lines where tenant_id=p_tenant and branch_id=p_branch and journal_id=j.id)<>4 then raise exception 'RW_ORIGINAL_GL_LINES_CONFLICT';end if;
 return jsonb_build_object('plan',plan,'originalJournalId',j.id,'originalDocumentId',d.id,'lines',actual);
end $gl$;

-- Atomic synthetic compensation: original sale/journal untouched, actual fixture
-- stock delta and opposite Finance V2 lines committed together. Full return only.
create function public.rw_cash_compensate_fixture_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_journal uuid,p_reversal uuid,p_hash text,p_evidence text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $exec$
declare s public.pos_sessions%rowtype;old public.rw_cash_compensation_fixture_v1%rowtype;g jsonb;plan jsonb;line jsonb;item jsonb;stock public.ingredients%rowtype;doc uuid;jid uuid;day date;due bigint;cogs bigint;oid uuid;idx int:=0;period public.finance_accounting_periods%rowtype;original public.finance_accounting_documents%rowtype;reversed jsonb:='[]';
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 if p_reversal is null or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' or p_evidence is null or p_evidence !~ '^SYNTHETIC-[A-Z0-9-]{8,80}$' then raise exception 'RW_COMPENSATION_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 perform 1 from public.rw_checkout_release where tenant_id=p_tenant and branch_id=p_branch and approval_ref='SYNTHETIC writer' and checkout_enabled and payment_enabled for share;
 if not found then raise exception 'RW_CHECKOUT_NOT_RELEASED';end if;
 perform 1 from public.tenants where id=p_tenant for update;
 perform 1 from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 if s.role<>'owner' then raise exception 'RW_REVERSAL_OWNER_REQUIRED';end if;
 select * into old from public.rw_cash_compensation_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request for update;
 if found then
  if old.reversal_id<>p_reversal or old.original_journal_id<>p_journal or old.plan_hash<>p_hash or old.evidence_ref<>p_evidence or old.actor_id<>p_actor then raise exception 'RW_COMPENSATION_CONFLICT';end if;
  if not exists(select 1 from public.rw_cash_intents_v1 i where i.tenant_id=p_tenant and i.branch_id=p_branch and i.request_id=p_request and i.actor_id=p_actor and i.device_id=s.device_id and i.resolved_at is not null)
  or not exists(select 1 from public.finance_accounting_journals where id=old.reversal_journal_id and tenant_id=p_tenant and branch_id=p_branch)
  or (select jsonb_agg(jsonb_build_object('accountId',account_id,'debitMinor',debit_minor,'creditMinor',credit_minor) order by line_no) from public.finance_accounting_journal_lines where tenant_id=p_tenant and branch_id=p_branch and journal_id=old.reversal_journal_id and currency='THB') is distinct from old.journal_snapshot
  or (select count(*) from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and ref_table='orders' and ref_id=old.order_id and movement_type='sale_void_restore')<>jsonb_array_length(old.stock_snapshot)
  or exists(select 1 from jsonb_array_elements(old.stock_snapshot) x where not exists(select 1 from public.stock_movements sm where sm.tenant_id=p_tenant and sm.branch_id=p_branch and sm.ref_table='orders' and sm.ref_id=old.order_id and sm.movement_type='sale_void_restore' and sm.ingredient_id=(x->>'ingredientId')::uuid and sm.quantity_delta=(x->>'returnPieces')::numeric and sm.request_id='rw-fixture-reverse:'||p_reversal::text||':'||sm.ingredient_id::text))
  then raise exception 'RW_COMPENSATION_REPLAY_CONFLICT';end if;
  return jsonb_build_object('status','synthetic_compensated','reversalId',p_reversal,'journalId',old.reversal_journal_id,'duplicate',true);
 end if;
 if not exists(select 1 from public.rw_cash_intents_v1 i join public.rw_cash_resolution_audit_v1 a using(tenant_id,branch_id,request_id) where i.tenant_id=p_tenant and i.branch_id=p_branch and i.request_id=p_request and i.actor_id=p_actor and i.device_id=s.device_id and i.resolved_at=a.resolved_at) then raise exception 'RW_COMPENSATION_ACK_REQUIRED';end if;
 day:=(clock_timestamp() at time zone 'Asia/Bangkok')::date;
 select * into period from public.finance_accounting_periods where tenant_id=p_tenant and branch_id=p_branch and period_month=date_trunc('month',day)::date for update;
 if not found or period.locked_at is not null then raise exception 'RW_COMPENSATION_PERIOD_CLOSED';end if;
 -- Lock source evidence and mapping; original posted journal/lines are immutable.
 perform 1 from public.finance_accounting_documents d join public.finance_accounting_journals j on j.document_id=d.id and j.tenant_id=d.tenant_id and j.branch_id=d.branch_id where j.id=p_journal and j.tenant_id=p_tenant and j.branch_id=p_branch for share of d;
 perform 1 from public.rw_cash_gl_mapping_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch for share;
 g:=public.rw_cash_original_gl_fixture_v1(p_tenant,p_branch,p_actor,p_session,p_request,p_journal);plan:=g->'plan';
 if plan->>'planHash' is distinct from p_hash then raise exception 'RW_COMPENSATION_PLAN_CHANGED';end if;
 due:=(plan->>'refundMinor')::bigint;cogs:=(plan->>'originalCogsMinor')::bigint;oid:=(plan->>'orderId')::uuid;
 select * into strict original from public.finance_accounting_documents where tenant_id=p_tenant and branch_id=p_branch and id=(g->>'originalDocumentId')::uuid;
 if original.prepared_by=p_actor then raise exception 'RW_COMPENSATION_SEPARATION_REQUIRED';end if;
 -- Only exact original cost with unchanged valuation basis; reject other returns.
 for item in select value from jsonb_array_elements(plan->'stockReturns') order by value->>'ingredientId' loop
  select * into stock from public.ingredients where id=(item->>'ingredientId')::uuid and tenant_id=p_tenant and branch_id=p_branch and base_unit='piece' for update;
  if not found or stock.quantity_on_hand<0 or stock.quantity_on_hand<>trunc(stock.quantity_on_hand) or stock.avg_unit_cost<0 or stock.avg_unit_cost*(item->>'returnPieces')::numeric*100 is distinct from (item->>'originalCogsMinor')::numeric then raise exception 'RW_COMPENSATION_VALUATION_REVIEW';end if;
  update public.ingredients set quantity_on_hand=quantity_on_hand+(item->>'returnPieces')::numeric where id=stock.id;
  insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,created_by,request_id) values(p_tenant,p_branch,stock.id,'sale_void_restore',(item->>'returnPieces')::numeric,'Synthetic full return only','orders',oid,p_actor,'rw-fixture-reverse:'||p_reversal::text||':'||stock.id::text);
 end loop;
 insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,source_document_id,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
 values(p_tenant,p_branch,'payment_voucher','SYNTHETIC-RW-REV-'||p_reversal::text,'Synthetic refund fixture',day,'THB',due,0,'issued',original.id,p_reversal,jsonb_build_object('source','synthetic_rw_compensation','requestId',p_request,'orderId',oid,'originalJournalId',p_journal,'planHash',p_hash,'evidenceRef',p_evidence),original.prepared_by,p_actor,clock_timestamp(),clock_timestamp()) returning id into doc;
 insert into public.finance_accounting_document_lines(tenant_id,branch_id,document_id,line_no,description,quantity,unit_minor,line_minor) values(p_tenant,p_branch,doc,1,'Synthetic refund only',1,due,due);
 insert into public.finance_accounting_journals(tenant_id,branch_id,document_id,posting_key,event_type,currency,accounting_date,debit_total_minor,credit_total_minor,posted_by)
 values(p_tenant,p_branch,doc,'synthetic-rw-reverse/'||p_reversal::text,'document_issued','THB',day,due+cogs,due+cogs,p_actor) returning id into jid;
 for line in select value from jsonb_array_elements(g->'lines') loop
  idx:=idx+1;
  insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor)
  values(p_tenant,p_branch,jid,idx,(line->>'accountId')::uuid,'THB',(line->>'creditMinor')::bigint,(line->>'debitMinor')::bigint);
  reversed:=reversed||jsonb_build_array(jsonb_build_object('accountId',line->>'accountId','debitMinor',(line->>'creditMinor')::bigint,'creditMinor',(line->>'debitMinor')::bigint));
 end loop;
 update public.finance_accounting_documents set posted_journal_id=jid,version=version+1 where id=doc;
 insert into public.finance_accounting_document_events(tenant_id,branch_id,document_id,action,old_status,new_status,actor_user_id,event_payload) values(p_tenant,p_branch,doc,'posted','issued','issued',p_actor,jsonb_build_object('journalId',jid,'originalJournalId',p_journal));
 insert into public.rw_cash_compensation_fixture_v1(tenant_id,branch_id,request_id,order_id,reversal_id,original_journal_id,reversal_journal_id,actor_id,session_id,shift_id,plan_hash,evidence_ref,refund_minor,stock_snapshot,journal_snapshot)
 values(p_tenant,p_branch,p_request,oid,p_reversal,p_journal,jid,p_actor,p_session,s.shift_id,p_hash,p_evidence,due,plan->'stockReturns',reversed);
 if s.expires_at<=clock_timestamp() then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 return jsonb_build_object('status','synthetic_compensated','reversalId',p_reversal,'journalId',jid,'duplicate',false);
end $exec$;
revoke all on function public.rw_cash_original_gl_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid),public.rw_cash_compensate_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;

-- Source-derived posting in the synthetic clone. Not a production finance approval RPC.
create function public.rw_cash_post_sale_gl_fixture_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_journal uuid,p_preparer uuid)
returns uuid language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $post$
declare s public.pos_sessions%rowtype;q public.rw_checkout_quotes%rowtype;m public.rw_cash_gl_mapping_fixture_v1%rowtype;v jsonb;due bigint;cogs bigint;doc uuid;day date;j public.finance_accounting_journals%rowtype;
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 perform 1 from public.tenants where id=p_tenant for update;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 if s.role<>'owner' or p_preparer is null or p_preparer=p_actor or p_journal is null or not exists(select 1 from public.users_profiles where id=p_preparer and is_active) then raise exception 'RW_GL_APPROVAL_REQUIRED';end if;
 v:=public.rw_cash_reconcile_atomic_v1(p_tenant,p_branch,p_actor,p_session,p_request);
 if v->>'status' is distinct from 'snapshot_paid' then raise exception 'RW_GL_SALE_REQUIRED';end if;
 select * into strict q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if q.vat_mode<>'disabled' or q.discount_minor<>0 then raise exception 'RW_GL_VAT_NOT_RELEASED';end if;
 due:=q.payable_minor;
 select sum(l.cogs_minor) into cogs from public.rw_checkout_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=p_request;
 if cogs is null or cogs<=0 then raise exception 'RW_GL_COST_UNSUPPORTED';end if;
 select * into m from public.rw_cash_gl_mapping_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch for share;
 if not found or (select count(*) from public.finance_accounting_chart where tenant_id=p_tenant and ((id in(m.cash_id,m.inventory_id) and account_type='asset') or (id=m.revenue_id and account_type='income') or (id=m.cogs_id and account_type='expense')))<>4 then raise exception 'RW_GL_MAPPING_REQUIRED';end if;
 select * into j from public.finance_accounting_journals where tenant_id=p_tenant and branch_id=p_branch and posting_key='synthetic-rw-sale/'||p_request::text;
 if found then
  if j.id<>p_journal then raise exception 'RW_GL_POST_CONFLICT';end if;
  perform public.rw_cash_original_gl_fixture_v1(p_tenant,p_branch,p_actor,p_session,p_request,p_journal);
  return j.id;
 end if;
 day:=(q.created_at at time zone 'Asia/Bangkok')::date;
 perform 1 from public.finance_accounting_periods where tenant_id=p_tenant and branch_id=p_branch and period_month=date_trunc('month',day)::date and locked_at is null for update;
 if not found then raise exception 'RW_COMPENSATION_PERIOD_CLOSED';end if;
 insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
 values(p_tenant,p_branch,'sales_invoice','SYNTHETIC-RW-SALE-'||p_request::text,'Synthetic original',day,'THB',due,0,'issued',p_request,jsonb_build_object('source','synthetic_rw_cash_sale','requestId',p_request,'orderId',q.order_id,'requestHash',q.request_hash),p_preparer,p_actor,clock_timestamp(),clock_timestamp()) returning id into doc;
 insert into public.finance_accounting_document_lines(tenant_id,branch_id,document_id,line_no,description,quantity,unit_minor,line_minor) values(p_tenant,p_branch,doc,1,'Synthetic sale only',1,due,due);
 insert into public.finance_accounting_journals(id,tenant_id,branch_id,document_id,posting_key,event_type,currency,accounting_date,debit_total_minor,credit_total_minor,posted_by) values(p_journal,p_tenant,p_branch,doc,'synthetic-rw-sale/'||p_request::text,'document_issued','THB',day,due+cogs,due+cogs,p_actor);
 insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor) values(p_tenant,p_branch,p_journal,1,m.cash_id,'THB',due,0),(p_tenant,p_branch,p_journal,2,m.revenue_id,'THB',0,due),(p_tenant,p_branch,p_journal,3,m.cogs_id,'THB',cogs,0),(p_tenant,p_branch,p_journal,4,m.inventory_id,'THB',0,cogs);
 update public.finance_accounting_documents set posted_journal_id=p_journal,version=version+1 where id=doc;
 insert into public.finance_accounting_document_events(tenant_id,branch_id,document_id,action,old_status,new_status,actor_user_id,event_payload) values(p_tenant,p_branch,doc,'posted','issued','issued',p_actor,jsonb_build_object('journalId',p_journal,'requestId',p_request));
 return p_journal;
end $post$;
revoke all on function public.rw_cash_post_sale_gl_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
