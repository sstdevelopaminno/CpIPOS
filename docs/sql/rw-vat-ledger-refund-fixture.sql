-- Synthetic VAT ledger/refund rehearsal, inside rollback-only marked clone.
do $guard$ begin if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if; end $guard$;
-- Native candidate writes real positive tax_minor only under the clone-only
-- scoped evidence trigger. Documents remain synthetic, not fiscal issuance.
create table public.rw_vat_ledger_fixture_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 event_kind text not null check(event_kind in ('sale','full_refund')),
 order_id uuid not null,invoice_id uuid not null,journal_id uuid not null,
 original_journal_id uuid,net_minor bigint not null check(net_minor>0),
 vat_minor bigint not null check(vat_minor>0),total_minor bigint not null,
 rate_bps integer not null check(rate_bps between 1 and 10000),
 cogs_minor bigint not null check(cogs_minor>0),
 actor_id uuid not null,session_id uuid not null,accountant_id uuid not null,
 snapshot_hash text not null check(snapshot_hash ~ '^[0-9a-f]{64}$'),
 evidence_ref text not null,created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,request_id,event_kind),
 unique(tenant_id,branch_id,journal_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_cash_intents_v1 on delete restrict,
 foreign key(tenant_id,branch_id,journal_id) references public.finance_accounting_journals(tenant_id,branch_id,id),
 foreign key(tenant_id,branch_id,original_journal_id) references public.finance_accounting_journals(tenant_id,branch_id,id),
 check(total_minor=net_minor+vat_minor),check(vat_minor=round(net_minor::numeric*rate_bps/10000)),
 check(actor_id<>accountant_id),check((event_kind='sale')=(original_journal_id is null))
);
create table public.rw_vat_refund_fixture_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 refund_id uuid not null,credit_note_id uuid not null,synthetic_note_no text not null,
 invoice_id uuid not null,journal_id uuid not null,amount_minor bigint not null check(amount_minor>0),
 actor_id uuid not null,session_id uuid not null,accountant_id uuid not null,shift_id uuid not null,
 evidence_ref text not null,draft_hash text not null,issued_snapshot jsonb not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,refund_id),
 unique(tenant_id,branch_id,credit_note_id),unique(tenant_id,branch_id,synthetic_note_no),
 unique(tenant_id,branch_id,invoice_id),unique(tenant_id,branch_id,evidence_ref),
 foreign key(tenant_id,branch_id,request_id) references public.rw_cash_intents_v1 on delete restrict,
 foreign key(tenant_id,branch_id,journal_id) references public.finance_accounting_journals(tenant_id,branch_id,id),
 check(actor_id<>accountant_id)
);
alter table public.rw_vat_ledger_fixture_v1 enable row level security;
alter table public.rw_vat_refund_fixture_v1 enable row level security;
revoke all on public.rw_vat_ledger_fixture_v1,public.rw_vat_refund_fixture_v1 from public,anon,authenticated,service_role;
create trigger rw_vat_ledger_fixture_immutable before update or delete on public.rw_vat_ledger_fixture_v1 for each row execute function public.finance_accounting_forbid_audit_mutation();
create trigger rw_vat_refund_fixture_immutable before update or delete on public.rw_vat_refund_fixture_v1 for each row execute function public.finance_accounting_forbid_audit_mutation();

-- Read current owner session and exact scoped accountant role. This does NOT
-- attest an independently authenticated accountant approval in production.
create function app.rw_vat_fixture_scope_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_accountant uuid)
returns public.pos_sessions language plpgsql volatile security invoker set search_path=pg_catalog,public,app as $scope$
declare s public.pos_sessions%rowtype;
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 perform 1 from public.rw_checkout_release where tenant_id=p_tenant and branch_id=p_branch and approval_ref='SYNTHETIC writer' and checkout_enabled and payment_enabled for share;
 if not found then raise exception 'RW_CHECKOUT_NOT_RELEASED';end if;
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 perform 1 from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 if s.role<>'owner' or p_accountant is null or p_accountant=p_actor then raise exception 'RW_VAT_APPROVAL_REQUIRED';end if;
 perform 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id where r.tenant_id=p_tenant and r.branch_id=p_branch and r.user_id=p_accountant and r.role::text='accountant' and u.is_active for share of r,u;
 if not found then raise exception 'RW_VAT_APPROVAL_REQUIRED';end if;
 return s;
end $scope$;

-- Generate exact canonical journal line projection. Account mapping is explicit.
create function app.rw_vat_fixture_lines_v1(q public.rw_checkout_quotes,p_cogs bigint,p_vat_account uuid,p_reverse boolean)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $lines$
declare m public.rw_cash_gl_mapping_fixture_v1%rowtype;v jsonb;
begin
 select * into m from public.rw_cash_gl_mapping_fixture_v1 where tenant_id=q.tenant_id and branch_id=q.branch_id;
 if not found or p_vat_account is null or p_vat_account in(m.cash_id,m.revenue_id,m.cogs_id,m.inventory_id) or
 (select count(*) from public.finance_accounting_chart where tenant_id=q.tenant_id and ((id in(m.cash_id,m.inventory_id) and account_type='asset') or (id=m.revenue_id and account_type='income') or (id=m.cogs_id and account_type='expense') or (id=p_vat_account and account_type='liability')))<>5 then raise exception 'RW_VAT_GL_MAPPING_REQUIRED';end if;
 v:=jsonb_build_array(jsonb_build_object('accountId',m.cash_id,'debitMinor',q.payable_minor,'creditMinor',0),jsonb_build_object('accountId',m.revenue_id,'debitMinor',0,'creditMinor',q.net_minor),jsonb_build_object('accountId',p_vat_account,'debitMinor',0,'creditMinor',q.vat_minor),jsonb_build_object('accountId',m.cogs_id,'debitMinor',p_cogs,'creditMinor',0),jsonb_build_object('accountId',m.inventory_id,'debitMinor',0,'creditMinor',p_cogs));
 if not p_reverse then return v;end if;
 select jsonb_agg(jsonb_build_object('accountId',x->'accountId','debitMinor',x->'creditMinor','creditMinor',x->'debitMinor') order by n) into v from jsonb_array_elements(v) with ordinality a(x,n);
 return v;
end $lines$;

create function app.rw_vat_fixture_gl_v1(q public.rw_checkout_quotes,p_actor uuid,p_accountant uuid,p_key uuid,p_journal uuid,p_lines jsonb,p_cogs bigint,p_source uuid,p_kind text,p_day date,p_invoice uuid)
returns uuid language plpgsql volatile security invoker set search_path=pg_catalog,public,app as $gl$
declare d uuid;x jsonb;n integer:=0;
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 perform 1 from public.finance_accounting_periods where tenant_id=q.tenant_id and branch_id=q.branch_id and period_month=date_trunc('month',p_day)::date and locked_at is null for update;
 if not found then raise exception 'RW_COMPENSATION_PERIOD_CLOSED';end if;
 insert into public.rw_native_vat_evidence_candidate_v1(tenant_id,branch_id,request_id,finance_request_key,invoice_id,event_kind,order_id,request_hash,net_minor,vat_minor,total_minor,actor_id,accountant_id,source_document_id)
 values(q.tenant_id,q.branch_id,q.request_id,p_key,p_invoice,p_kind,q.order_id,q.request_hash,q.net_minor,q.vat_minor,q.payable_minor,p_actor,p_accountant,p_source);
 insert into public.finance_accounting_documents(tenant_id,branch_id,document_kind,document_no,counterparty_name,document_date,currency,amount_minor,tax_minor,status,source_document_id,request_key,request_snapshot,prepared_by,approved_by,approved_at,issued_at)
 values(q.tenant_id,q.branch_id,case when p_kind='sale' then 'sales_invoice' else 'payment_voucher' end,'SYNTHETIC-VAT-'||p_key::text,'Synthetic internal envelope - not fiscal document',p_day,'THB',q.payable_minor,q.vat_minor,'issued',p_source,p_key,jsonb_build_object('source','rw_native_vat_candidate','tax_state','vat_recorded','kind',p_kind,'requestId',q.request_id,'orderId',q.order_id,'requestHash',q.request_hash,'invoiceId',p_invoice),p_accountant,p_actor,clock_timestamp(),clock_timestamp()) returning id into d;
 insert into public.finance_accounting_document_lines(tenant_id,branch_id,document_id,line_no,description,quantity,unit_minor,line_minor) values(q.tenant_id,q.branch_id,d,1,'Synthetic internal accounting total only',1,q.payable_minor,q.payable_minor);
 insert into public.finance_accounting_journals(id,tenant_id,branch_id,document_id,posting_key,event_type,currency,accounting_date,debit_total_minor,credit_total_minor,posted_by) values(p_journal,q.tenant_id,q.branch_id,d,'synthetic-vat/'||p_kind||'/'||q.request_id::text,'document_issued','THB',p_day,q.payable_minor+p_cogs,q.payable_minor+p_cogs,p_actor);
 for x in select value from jsonb_array_elements(p_lines) loop
  n:=n+1;
  insert into public.finance_accounting_journal_lines(tenant_id,branch_id,journal_id,line_no,account_id,currency,debit_minor,credit_minor) values(q.tenant_id,q.branch_id,p_journal,n,(x->>'accountId')::uuid,'THB',(x->>'debitMinor')::bigint,(x->>'creditMinor')::bigint);
 end loop;
 update public.finance_accounting_documents set posted_journal_id=p_journal,version=version+1 where id=d;
 insert into public.finance_accounting_document_events(tenant_id,branch_id,document_id,action,old_status,new_status,actor_user_id,event_payload) values(q.tenant_id,q.branch_id,d,'posted','issued','issued',p_actor,jsonb_build_object('journalId',p_journal,'source','synthetic VAT ledger'));
 return d;
end $gl$;

create function public.rw_post_vat_sale_fixture_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_invoice uuid,p_journal uuid,p_accountant uuid,p_vat_account uuid)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app as $sale$
declare s public.pos_sessions%rowtype;q public.rw_checkout_quotes%rowtype;i public.pos_tax_invoices%rowtype;old public.rw_vat_ledger_fixture_v1%rowtype;cogs bigint;lines jsonb;actual jsonb;h text;
begin
 s:=app.rw_vat_fixture_scope_v1(p_tenant,p_branch,p_actor,p_session,p_accountant);
 if public.rw_cash_reconcile_atomic_v1(p_tenant,p_branch,p_actor,p_session,p_request)->>'status' is distinct from 'snapshot_paid' then raise exception 'RW_GL_SALE_REQUIRED';end if;
 select * into strict q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if q.vat_mode<>'exclusive' or q.vat_minor<=0 or q.discount_minor<>0 then raise exception 'RW_GL_VAT_REQUIRED';end if;
 select * into i from public.pos_tax_invoices where tenant_id=p_tenant and branch_id=p_branch and id=p_invoice and order_id=q.order_id for share;
 if not found or i.status<>'issued' or i.subtotal_before_vat*100<>q.net_minor or i.vat_amount*100<>q.vat_minor or i.total_amount*100<>q.payable_minor or i.vat_rate_pct*100<>q.rate_bps then raise exception 'RW_VAT_INVOICE_CONFLICT';end if;
 select sum(l.cogs_minor) into cogs from public.rw_checkout_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=p_request;
 if cogs is null or cogs<=0 then raise exception 'RW_GL_COST_UNSUPPORTED';end if;
 lines:=app.rw_vat_fixture_lines_v1(q,cogs,p_vat_account,false);
 h:=encode(sha256(convert_to(jsonb_build_array(q.request_hash,p_invoice,i.invoice_no,i.issued_at,i.recipient_snapshot,i.receipt_snapshot,q.fiscal_snapshot,lines)::text,'UTF8')),'hex');
 select * into old from public.rw_vat_ledger_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and event_kind='sale';
 if found then
  select jsonb_agg(jsonb_build_object('accountId',account_id,'debitMinor',debit_minor,'creditMinor',credit_minor) order by line_no) into actual from public.finance_accounting_journal_lines where tenant_id=p_tenant and branch_id=p_branch and journal_id=old.journal_id and currency='THB';
  if old.journal_id<>p_journal or old.snapshot_hash<>h or old.accountant_id<>p_accountant or actual is distinct from lines then raise exception 'RW_VAT_POST_CONFLICT';end if;
  return jsonb_build_object('journalId',p_journal,'duplicate',true);
 end if;
 perform app.rw_vat_fixture_gl_v1(q,p_actor,p_accountant,p_request,p_journal,lines,cogs,null,'sale',(q.created_at at time zone 'Asia/Bangkok')::date,p_invoice);
 insert into public.rw_vat_ledger_fixture_v1(tenant_id,branch_id,request_id,event_kind,order_id,invoice_id,journal_id,net_minor,vat_minor,total_minor,rate_bps,cogs_minor,actor_id,session_id,accountant_id,snapshot_hash,evidence_ref) values(p_tenant,p_branch,p_request,'sale',q.order_id,p_invoice,p_journal,q.net_minor,q.vat_minor,q.payable_minor,q.rate_bps,cogs,p_actor,p_session,p_accountant,h,'SYNTHETIC-SALE');
 return jsonb_build_object('journalId',p_journal,'duplicate',false);
end $sale$;

-- REVIEW ONLY: simulated verified gateway claims and separate accountant
-- approval. SQL tests set claims explicitly; they do NOT verify a real JWT,
-- Supabase Auth session or MFA. No production identity provider integration.
create table public.rw_fiscal_auth_session_fixture_v1(
 id uuid primary key,user_id uuid not null references public.users_profiles(id),
 expires_at timestamptz not null,revoked_at timestamptz,aal text not null check(aal='aal2')
);
create table public.rw_fiscal_approval_fixture_v1(
 id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 draft_id uuid not null,invoice_id uuid not null,actor_id uuid not null,accountant_id uuid not null,
 auth_session_id uuid not null references public.rw_fiscal_auth_session_fixture_v1(id),
 refund_id uuid not null,credit_note_id uuid not null,journal_id uuid not null,
  amount_minor bigint not null check(amount_minor>0),draft_hash text not null check(draft_hash ~ '^[0-9a-f]{64}$'),
 evidence_ref text not null,physical_evidence_hash text not null check(physical_evidence_hash ~ '^[0-9a-f]{64}
 expires_at timestamptz not null,
 unique(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,refund_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_credit_note_review_fixture_v1(tenant_id,branch_id,request_id) on delete restrict,
 check(actor_id<>accountant_id),check(expires_at>approved_at)
);
alter table public.rw_fiscal_auth_session_fixture_v1 enable row level security;
alter table public.rw_fiscal_approval_fixture_v1 enable row level security;
revoke all on public.rw_fiscal_auth_session_fixture_v1,public.rw_fiscal_approval_fixture_v1 from public,anon,authenticated,service_role;
create trigger rw_fiscal_approval_fixture_immutable before update or delete on public.rw_fiscal_approval_fixture_v1 for each row execute function public.finance_accounting_forbid_audit_mutation();

create function public.rw_approve_fiscal_refund_fixture_v1(p_tenant uuid,p_branch uuid,p_request uuid,p_draft uuid,p_invoice uuid,p_refund uuid,p_credit_note uuid,p_journal uuid,p_hash text,p_evidence text)
returns uuid language plpgsql volatile security definer set search_path=pg_catalog,public,app set lock_timeout='3s' as $approval$
declare claims jsonb; principal uuid; auth_sid uuid; sess public.rw_fiscal_auth_session_fixture_v1%rowtype; d public.rw_credit_note_review_fixture_v1%rowtype; approval_id uuid;physical_hash text;
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 if current_setting('role',true) is distinct from 'authenticated' then raise exception 'RW_FISCAL_AUTH_CONTEXT_REQUIRED';end if;
 begin
  claims:=nullif(current_setting('request.jwt.claims',true),'')::jsonb;
  principal:=(claims->>'sub')::uuid;auth_sid:=(claims->>'session_id')::uuid;
 exception when invalid_text_representation then raise exception 'RW_FISCAL_AUTH_CONTEXT_REQUIRED';end;
 if principal is null or auth_sid is null or claims->>'aal' is distinct from 'aal2' then raise exception 'RW_FISCAL_AUTH_CONTEXT_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 if not found then raise exception 'RW_FISCAL_APPROVER_FORBIDDEN';end if;
 perform 1 from public.branches where id=p_branch and tenant_id=p_tenant and is_active for share;
 if not found then raise exception 'RW_FISCAL_APPROVER_FORBIDDEN';end if;
 perform 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id where r.tenant_id=p_tenant and r.branch_id=p_branch and r.user_id=principal and r.role::text='accountant' and u.is_active for share of r,u;
 if not found then raise exception 'RW_FISCAL_APPROVER_FORBIDDEN';end if;
 select * into sess from public.rw_fiscal_auth_session_fixture_v1 where id=auth_sid and user_id=principal and revoked_at is null and expires_at>clock_timestamp() and aal='aal2' for share;
 if not found then raise exception 'RW_FISCAL_AUTH_SESSION_INVALID';end if;
 select * into d from public.rw_credit_note_review_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and draft_id=p_draft and invoice_id=p_invoice and snapshot_hash=p_hash for share;
 if not found or d.actor_id=principal then raise exception 'RW_FISCAL_APPROVAL_SCOPE_CONFLICT';end if;
 if p_refund is null or p_credit_note is null or p_journal is null or p_evidence is null or p_evidence !~ '^SYNTHETIC-[A-Z0-9-]{8,80}$' then raise exception 'RW_REFUND_INVALID';end if;
 physical_hash:=app.rw_refund_require_physical_v1(p_tenant,p_branch,p_request,p_refund,d.actor_id,p_hash,(d.snapshot->>'proposedRefundMinor')::bigint,p_evidence);
 insert into public.rw_fiscal_approval_fixture_v1(tenant_id,branch_id,request_id,draft_id,invoice_id,actor_id,accountant_id,auth_session_id,refund_id,credit_note_id,journal_id,amount_minor,draft_hash,evidence_ref,physical_evidence_hash,expires_at)
 values(p_tenant,p_branch,p_request,p_draft,p_invoice,d.actor_id,principal,auth_sid,p_refund,p_credit_note,p_journal,(d.snapshot->>'proposedRefundMinor')::bigint,p_hash,p_evidence,physical_hash,least(sess.expires_at,clock_timestamp()+interval '5 minutes'))
 returning id into approval_id;
 return approval_id;
end $approval$;
revoke all on function public.rw_approve_fiscal_refund_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;
-- Only this disposable fixture grants the simulated authenticated role access.
grant execute on function public.rw_approve_fiscal_refund_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text) to authenticated;

-- Explicit single-use consumption, committed atomically with refund effects.
-- No UPDATE of the original approval is required or permitted.
create table public.rw_fiscal_approval_consumption_fixture_v1(
 approval_id uuid primary key references public.rw_fiscal_approval_fixture_v1(id) on delete restrict,
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,refund_id uuid not null,
 consumed_at timestamptz not null default clock_timestamp(),
 unique(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,refund_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_vat_refund_fixture_v1(tenant_id,branch_id,request_id) deferrable initially deferred
);
alter table public.rw_fiscal_approval_consumption_fixture_v1 enable row level security;
revoke all on public.rw_fiscal_approval_consumption_fixture_v1 from public,anon,authenticated,service_role;
create trigger rw_fiscal_consumption_fixture_immutable before update or delete on public.rw_fiscal_approval_consumption_fixture_v1 for each row execute function public.finance_accounting_forbid_audit_mutation();

create function public.rw_refund_vat_fixture_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_invoice uuid,p_draft uuid,p_refund uuid,p_credit_note uuid,p_journal uuid,p_accountant uuid,p_vat_account uuid,p_hash text,p_evidence text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app as $refund$
declare s public.pos_sessions%rowtype;q public.rw_checkout_quotes%rowtype;orig public.rw_vat_ledger_fixture_v1%rowtype;old public.rw_vat_refund_fixture_v1%rowtype;proposal jsonb;lines jsonb;doc uuid;note text;issued jsonb;day date;approval_id uuid;original_plan jsonb;actual_reverse jsonb;physical_hash text;
begin
 s:=app.rw_vat_fixture_scope_v1(p_tenant,p_branch,p_actor,p_session,p_accountant);
 if p_refund is null or p_credit_note is null or p_journal is null or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' or p_evidence is null or p_evidence !~ '^SYNTHETIC-[A-Z0-9-]{8,80}$' then raise exception 'RW_REFUND_INVALID';end if;
 select * into strict q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and device_id=s.device_id;
 select * into orig from public.rw_vat_ledger_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and event_kind='sale';
 if not found or orig.invoice_id<>p_invoice then raise exception 'RW_VAT_ORIGINAL_REQUIRED';end if;
 -- Revalidate original journal and invoice before accepting a new refund.
 perform public.rw_post_vat_sale_fixture_v1(p_tenant,p_branch,p_actor,p_session,p_request,p_invoice,orig.journal_id,p_accountant,p_vat_account);
 original_plan:=app.rw_refund_original_ledger_v1(p_tenant,p_branch,p_request,p_invoice,orig.journal_id,app.rw_vat_fixture_lines_v1(q,orig.cogs_minor,p_vat_account,false));
 proposal:=public.rw_prepare_credit_note_fixture_v1(p_tenant,p_branch,p_actor,p_session,p_request,p_invoice,p_draft);
 if proposal->>'snapshotHash' is distinct from p_hash then raise exception 'RW_REFUND_DRAFT_CONFLICT';end if;
 select * into old from public.rw_vat_refund_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if found then
  if old.refund_id<>p_refund or old.credit_note_id<>p_credit_note or old.journal_id<>p_journal or old.draft_hash<>p_hash or old.evidence_ref<>p_evidence or old.accountant_id<>p_accountant then raise exception 'RW_REFUND_REPLAY_CONFLICT';end if;
  if not exists(select 1 from public.rw_fiscal_approval_consumption_fixture_v1 c where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_id=p_request and c.refund_id=p_refund and c.approval_id::text=old.issued_snapshot->>'approvalId') then raise exception 'RW_FISCAL_CONSUMPTION_INTEGRITY';end if;
  select jsonb_agg(jsonb_build_object('accountId',l.account_id,'debitMinor',l.debit_minor,'creditMinor',l.credit_minor) order by l.line_no) into actual_reverse from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=old.journal_id and l.currency='THB';
  if actual_reverse is distinct from original_plan->'inverseLines' then raise exception 'RW_REFUND_REPLAY_LEDGER_CONFLICT';end if;
  physical_hash:=app.rw_refund_require_physical_v1(p_tenant,p_branch,p_request,p_refund,p_actor,p_hash,q.payable_minor,p_evidence);
  if old.issued_snapshot->>'physicalEvidenceHash' is distinct from physical_hash then raise exception 'RW_REFUND_PHYSICAL_EVIDENCE_CONFLICT';end if;
  perform app.rw_refund_restore_stock_v1(p_tenant,p_branch,p_request,p_refund,p_actor,true);
  return jsonb_build_object('status','synthetic_refund_recorded','refundId',p_refund,'creditNoteId',p_credit_note,'journalId',p_journal,'duplicate',true);
 end if;

 -- New refund must consume the exact independently recorded approval.
 select ap.id,ap.physical_evidence_hash into approval_id,physical_hash from public.rw_fiscal_approval_fixture_v1 ap
 join public.rw_fiscal_auth_session_fixture_v1 auths on auths.id=ap.auth_session_id and auths.user_id=ap.accountant_id
 where ap.tenant_id=p_tenant and ap.branch_id=p_branch and ap.request_id=p_request
 and ap.draft_id=p_draft and ap.invoice_id=p_invoice and ap.actor_id=p_actor and ap.accountant_id=p_accountant
 and ap.refund_id=p_refund and ap.credit_note_id=p_credit_note and ap.journal_id=p_journal
 and ap.amount_minor=q.payable_minor and ap.draft_hash=p_hash and ap.evidence_ref=p_evidence
 and ap.expires_at>clock_timestamp() and auths.expires_at>clock_timestamp() and auths.revoked_at is null and auths.aal='aal2'
 for share of ap,auths;
 if not found then raise exception 'RW_FISCAL_INDEPENDENT_APPROVAL_REQUIRED';end if;
 if physical_hash is distinct from app.rw_refund_require_physical_v1(p_tenant,p_branch,p_request,p_refund,p_actor,p_hash,q.payable_minor,p_evidence) then raise exception 'RW_REFUND_PHYSICAL_EVIDENCE_CONFLICT';end if;
 insert into public.rw_fiscal_approval_consumption_fixture_v1(approval_id,tenant_id,branch_id,request_id,refund_id)
 values(approval_id,p_tenant,p_branch,p_request,p_refund);
 if not exists(select 1 from public.rw_cash_intents_v1 i join public.rw_cash_resolution_audit_v1 a using(tenant_id,branch_id,request_id) where i.tenant_id=p_tenant and i.branch_id=p_branch and i.request_id=p_request and i.resolved_at=a.resolved_at and i.actor_id=p_actor and i.device_id=s.device_id) then raise exception 'RW_REFUND_ACK_REQUIRED';end if;
 if exists(select 1 from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and ref_table='orders' and ref_id=q.order_id and movement_type<>'sale_deduction') then raise exception 'RW_REFUND_STOCK_CONFLICT';end if;
 day:=(clock_timestamp() at time zone 'Asia/Bangkok')::date;
 perform 1 from public.finance_accounting_periods where tenant_id=p_tenant and branch_id=p_branch and period_month=date_trunc('month',day)::date and locked_at is null for update;
 if not found then raise exception 'RW_COMPENSATION_PERIOD_CLOSED';end if;
 perform app.rw_refund_restore_stock_v1(p_tenant,p_branch,p_request,p_refund,p_actor,false);
 doc:=(original_plan->>'sourceDocumentId')::uuid;
 lines:=original_plan->'inverseLines';
 perform app.rw_vat_fixture_gl_v1(q,p_actor,p_accountant,p_refund,p_journal,lines,orig.cogs_minor,doc,'full_refund',day,p_invoice);
 note:='SYNTHETIC-CN-'||p_credit_note::text;
 issued:=proposal||jsonb_build_object('approvalId',approval_id,'physicalEvidenceHash',physical_hash,'status','synthetic_credit_note_recorded','syntheticNoteNo',note,'creditNoteId',p_credit_note,'refundId',p_refund,'issued',false,'refundRecorded',true,'physicalCashVerified',false,'financePostingAllowed',false);
 insert into public.rw_vat_ledger_fixture_v1(tenant_id,branch_id,request_id,event_kind,order_id,invoice_id,journal_id,original_journal_id,net_minor,vat_minor,total_minor,rate_bps,cogs_minor,actor_id,session_id,accountant_id,snapshot_hash,evidence_ref) values(p_tenant,p_branch,p_request,'full_refund',q.order_id,p_invoice,p_journal,orig.journal_id,q.net_minor,q.vat_minor,q.payable_minor,q.rate_bps,orig.cogs_minor,p_actor,p_session,p_accountant,p_hash,p_evidence);
 insert into public.rw_vat_refund_fixture_v1(tenant_id,branch_id,request_id,refund_id,credit_note_id,synthetic_note_no,invoice_id,journal_id,amount_minor,actor_id,session_id,accountant_id,shift_id,evidence_ref,draft_hash,issued_snapshot) values(p_tenant,p_branch,p_request,p_refund,p_credit_note,note,p_invoice,p_journal,q.payable_minor,p_actor,p_session,p_accountant,s.shift_id,p_evidence,p_hash,issued);
 if s.expires_at<=clock_timestamp() then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 -- Recheck wall clock after all writes; session row and approver role remain
 -- locked until transaction end. A failed check rolls back consumption too.
 if not exists(select 1 from public.rw_fiscal_approval_fixture_v1 ap join public.rw_fiscal_auth_session_fixture_v1 auths on auths.id=ap.auth_session_id
 where ap.id=approval_id and ap.expires_at>clock_timestamp() and auths.expires_at>clock_timestamp() and auths.revoked_at is null)
 then raise exception 'RW_FISCAL_INDEPENDENT_APPROVAL_REQUIRED';end if;
 return jsonb_build_object('status','synthetic_refund_recorded','refundId',p_refund,'creditNoteId',p_credit_note,'journalId',p_journal,'duplicate',false);
end $refund$;
revoke all on function app.rw_vat_fixture_scope_v1(uuid,uuid,uuid,uuid,uuid),app.rw_vat_fixture_lines_v1(public.rw_checkout_quotes,bigint,uuid,boolean),app.rw_vat_fixture_gl_v1(public.rw_checkout_quotes,uuid,uuid,uuid,uuid,jsonb,bigint,uuid,text,date,uuid),public.rw_post_vat_sale_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid),public.rw_refund_vat_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;
),approved_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 unique(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,refund_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_credit_note_review_fixture_v1(tenant_id,branch_id,request_id) on delete restrict,
 check(actor_id<>accountant_id),check(expires_at>approved_at)
);
alter table public.rw_fiscal_auth_session_fixture_v1 enable row level security;
alter table public.rw_fiscal_approval_fixture_v1 enable row level security;
revoke all on public.rw_fiscal_auth_session_fixture_v1,public.rw_fiscal_approval_fixture_v1 from public,anon,authenticated,service_role;
create trigger rw_fiscal_approval_fixture_immutable before update or delete on public.rw_fiscal_approval_fixture_v1 for each row execute function public.finance_accounting_forbid_audit_mutation();

create function public.rw_approve_fiscal_refund_fixture_v1(p_tenant uuid,p_branch uuid,p_request uuid,p_draft uuid,p_invoice uuid,p_refund uuid,p_credit_note uuid,p_journal uuid,p_hash text,p_evidence text)
returns uuid language plpgsql volatile security definer set search_path=pg_catalog,public,app set lock_timeout='3s' as $approval$
declare claims jsonb; principal uuid; auth_sid uuid; sess public.rw_fiscal_auth_session_fixture_v1%rowtype; d public.rw_credit_note_review_fixture_v1%rowtype; approval_id uuid;
begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or (select shobj_description(db.oid,'pg_database') from pg_database db where db.datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1' then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 if current_setting('role',true) is distinct from 'authenticated' then raise exception 'RW_FISCAL_AUTH_CONTEXT_REQUIRED';end if;
 begin
  claims:=nullif(current_setting('request.jwt.claims',true),'')::jsonb;
  principal:=(claims->>'sub')::uuid;auth_sid:=(claims->>'session_id')::uuid;
 exception when invalid_text_representation then raise exception 'RW_FISCAL_AUTH_CONTEXT_REQUIRED';end;
 if principal is null or auth_sid is null or claims->>'aal' is distinct from 'aal2' then raise exception 'RW_FISCAL_AUTH_CONTEXT_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 if not found then raise exception 'RW_FISCAL_APPROVER_FORBIDDEN';end if;
 perform 1 from public.branches where id=p_branch and tenant_id=p_tenant and is_active for share;
 if not found then raise exception 'RW_FISCAL_APPROVER_FORBIDDEN';end if;
 perform 1 from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id where r.tenant_id=p_tenant and r.branch_id=p_branch and r.user_id=principal and r.role::text='accountant' and u.is_active for share of r,u;
 if not found then raise exception 'RW_FISCAL_APPROVER_FORBIDDEN';end if;
 select * into sess from public.rw_fiscal_auth_session_fixture_v1 where id=auth_sid and user_id=principal and revoked_at is null and expires_at>clock_timestamp() and aal='aal2' for share;
 if not found then raise exception 'RW_FISCAL_AUTH_SESSION_INVALID';end if;
 select * into d from public.rw_credit_note_review_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and draft_id=p_draft and invoice_id=p_invoice and snapshot_hash=p_hash for share;
 if not found or d.actor_id=principal then raise exception 'RW_FISCAL_APPROVAL_SCOPE_CONFLICT';end if;
 if p_refund is null or p_credit_note is null or p_journal is null or p_evidence is null or p_evidence !~ '^SYNTHETIC-[A-Z0-9-]{8,80}$' then raise exception 'RW_REFUND_INVALID';end if;
 insert into public.rw_fiscal_approval_fixture_v1(tenant_id,branch_id,request_id,draft_id,invoice_id,actor_id,accountant_id,auth_session_id,refund_id,credit_note_id,journal_id,amount_minor,draft_hash,evidence_ref,expires_at)
 values(p_tenant,p_branch,p_request,p_draft,p_invoice,d.actor_id,principal,auth_sid,p_refund,p_credit_note,p_journal,(d.snapshot->>'proposedRefundMinor')::bigint,p_hash,p_evidence,least(sess.expires_at,clock_timestamp()+interval '5 minutes'))
 returning id into approval_id;
 return approval_id;
end $approval$;
revoke all on function public.rw_approve_fiscal_refund_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;
-- Only this disposable fixture grants the simulated authenticated role access.
grant execute on function public.rw_approve_fiscal_refund_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text) to authenticated;

-- Explicit single-use consumption, committed atomically with refund effects.
-- No UPDATE of the original approval is required or permitted.
create table public.rw_fiscal_approval_consumption_fixture_v1(
 approval_id uuid primary key references public.rw_fiscal_approval_fixture_v1(id) on delete restrict,
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,refund_id uuid not null,
 consumed_at timestamptz not null default clock_timestamp(),
 unique(tenant_id,branch_id,request_id),unique(tenant_id,branch_id,refund_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_vat_refund_fixture_v1(tenant_id,branch_id,request_id) deferrable initially deferred
);
alter table public.rw_fiscal_approval_consumption_fixture_v1 enable row level security;
revoke all on public.rw_fiscal_approval_consumption_fixture_v1 from public,anon,authenticated,service_role;
create trigger rw_fiscal_consumption_fixture_immutable before update or delete on public.rw_fiscal_approval_consumption_fixture_v1 for each row execute function public.finance_accounting_forbid_audit_mutation();

create function public.rw_refund_vat_fixture_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_invoice uuid,p_draft uuid,p_refund uuid,p_credit_note uuid,p_journal uuid,p_accountant uuid,p_vat_account uuid,p_hash text,p_evidence text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app as $refund$
declare s public.pos_sessions%rowtype;q public.rw_checkout_quotes%rowtype;orig public.rw_vat_ledger_fixture_v1%rowtype;old public.rw_vat_refund_fixture_v1%rowtype;proposal jsonb;lines jsonb;doc uuid;note text;issued jsonb;day date;approval_id uuid;original_plan jsonb;actual_reverse jsonb;
begin
 s:=app.rw_vat_fixture_scope_v1(p_tenant,p_branch,p_actor,p_session,p_accountant);
 if p_refund is null or p_credit_note is null or p_journal is null or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' or p_evidence is null or p_evidence !~ '^SYNTHETIC-[A-Z0-9-]{8,80}$' then raise exception 'RW_REFUND_INVALID';end if;
 select * into strict q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and device_id=s.device_id;
 select * into orig from public.rw_vat_ledger_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and event_kind='sale';
 if not found or orig.invoice_id<>p_invoice then raise exception 'RW_VAT_ORIGINAL_REQUIRED';end if;
 -- Revalidate original journal and invoice before accepting a new refund.
 perform public.rw_post_vat_sale_fixture_v1(p_tenant,p_branch,p_actor,p_session,p_request,p_invoice,orig.journal_id,p_accountant,p_vat_account);
 original_plan:=app.rw_refund_original_ledger_v1(p_tenant,p_branch,p_request,p_invoice,orig.journal_id,app.rw_vat_fixture_lines_v1(q,orig.cogs_minor,p_vat_account,false));
 proposal:=public.rw_prepare_credit_note_fixture_v1(p_tenant,p_branch,p_actor,p_session,p_request,p_invoice,p_draft);
 if proposal->>'snapshotHash' is distinct from p_hash then raise exception 'RW_REFUND_DRAFT_CONFLICT';end if;
 select * into old from public.rw_vat_refund_fixture_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if found then
  if old.refund_id<>p_refund or old.credit_note_id<>p_credit_note or old.journal_id<>p_journal or old.draft_hash<>p_hash or old.evidence_ref<>p_evidence or old.accountant_id<>p_accountant then raise exception 'RW_REFUND_REPLAY_CONFLICT';end if;
  if not exists(select 1 from public.rw_fiscal_approval_consumption_fixture_v1 c where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_id=p_request and c.refund_id=p_refund and c.approval_id::text=old.issued_snapshot->>'approvalId') then raise exception 'RW_FISCAL_CONSUMPTION_INTEGRITY';end if;
  select jsonb_agg(jsonb_build_object('accountId',l.account_id,'debitMinor',l.debit_minor,'creditMinor',l.credit_minor) order by l.line_no) into actual_reverse from public.finance_accounting_journal_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.journal_id=old.journal_id and l.currency='THB';
  if actual_reverse is distinct from original_plan->'inverseLines' then raise exception 'RW_REFUND_REPLAY_LEDGER_CONFLICT';end if;
  perform app.rw_refund_restore_stock_v1(p_tenant,p_branch,p_request,p_refund,p_actor,true);
  return jsonb_build_object('status','synthetic_refund_recorded','refundId',p_refund,'creditNoteId',p_credit_note,'journalId',p_journal,'duplicate',true);
 end if;

 -- New refund must consume the exact independently recorded approval.
 select ap.id into approval_id from public.rw_fiscal_approval_fixture_v1 ap
 join public.rw_fiscal_auth_session_fixture_v1 auths on auths.id=ap.auth_session_id and auths.user_id=ap.accountant_id
 where ap.tenant_id=p_tenant and ap.branch_id=p_branch and ap.request_id=p_request
 and ap.draft_id=p_draft and ap.invoice_id=p_invoice and ap.actor_id=p_actor and ap.accountant_id=p_accountant
 and ap.refund_id=p_refund and ap.credit_note_id=p_credit_note and ap.journal_id=p_journal
 and ap.amount_minor=q.payable_minor and ap.draft_hash=p_hash and ap.evidence_ref=p_evidence
 and ap.expires_at>clock_timestamp() and auths.expires_at>clock_timestamp() and auths.revoked_at is null and auths.aal='aal2'
 for share of ap,auths;
 if not found then raise exception 'RW_FISCAL_INDEPENDENT_APPROVAL_REQUIRED';end if;
 insert into public.rw_fiscal_approval_consumption_fixture_v1(approval_id,tenant_id,branch_id,request_id,refund_id)
 values(approval_id,p_tenant,p_branch,p_request,p_refund);
 if not exists(select 1 from public.rw_cash_intents_v1 i join public.rw_cash_resolution_audit_v1 a using(tenant_id,branch_id,request_id) where i.tenant_id=p_tenant and i.branch_id=p_branch and i.request_id=p_request and i.resolved_at=a.resolved_at and i.actor_id=p_actor and i.device_id=s.device_id) then raise exception 'RW_REFUND_ACK_REQUIRED';end if;
 if exists(select 1 from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and ref_table='orders' and ref_id=q.order_id and movement_type<>'sale_deduction') then raise exception 'RW_REFUND_STOCK_CONFLICT';end if;
 day:=(clock_timestamp() at time zone 'Asia/Bangkok')::date;
 perform 1 from public.finance_accounting_periods where tenant_id=p_tenant and branch_id=p_branch and period_month=date_trunc('month',day)::date and locked_at is null for update;
 if not found then raise exception 'RW_COMPENSATION_PERIOD_CLOSED';end if;
 perform app.rw_refund_restore_stock_v1(p_tenant,p_branch,p_request,p_refund,p_actor,false);
 doc:=(original_plan->>'sourceDocumentId')::uuid;
 lines:=original_plan->'inverseLines';
 perform app.rw_vat_fixture_gl_v1(q,p_actor,p_accountant,p_refund,p_journal,lines,orig.cogs_minor,doc,'full_refund',day,p_invoice);
 note:='SYNTHETIC-CN-'||p_credit_note::text;
 issued:=proposal||jsonb_build_object('approvalId',approval_id,'status','synthetic_credit_note_recorded','syntheticNoteNo',note,'creditNoteId',p_credit_note,'refundId',p_refund,'issued',false,'refundRecorded',true,'physicalCashVerified',false,'financePostingAllowed',false);
 insert into public.rw_vat_ledger_fixture_v1(tenant_id,branch_id,request_id,event_kind,order_id,invoice_id,journal_id,original_journal_id,net_minor,vat_minor,total_minor,rate_bps,cogs_minor,actor_id,session_id,accountant_id,snapshot_hash,evidence_ref) values(p_tenant,p_branch,p_request,'full_refund',q.order_id,p_invoice,p_journal,orig.journal_id,q.net_minor,q.vat_minor,q.payable_minor,q.rate_bps,orig.cogs_minor,p_actor,p_session,p_accountant,p_hash,p_evidence);
 insert into public.rw_vat_refund_fixture_v1(tenant_id,branch_id,request_id,refund_id,credit_note_id,synthetic_note_no,invoice_id,journal_id,amount_minor,actor_id,session_id,accountant_id,shift_id,evidence_ref,draft_hash,issued_snapshot) values(p_tenant,p_branch,p_request,p_refund,p_credit_note,note,p_invoice,p_journal,q.payable_minor,p_actor,p_session,p_accountant,s.shift_id,p_evidence,p_hash,issued);
 if s.expires_at<=clock_timestamp() then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 -- Recheck wall clock after all writes; session row and approver role remain
 -- locked until transaction end. A failed check rolls back consumption too.
 if not exists(select 1 from public.rw_fiscal_approval_fixture_v1 ap join public.rw_fiscal_auth_session_fixture_v1 auths on auths.id=ap.auth_session_id
 where ap.id=approval_id and ap.expires_at>clock_timestamp() and auths.expires_at>clock_timestamp() and auths.revoked_at is null)
 then raise exception 'RW_FISCAL_INDEPENDENT_APPROVAL_REQUIRED';end if;
 return jsonb_build_object('status','synthetic_refund_recorded','refundId',p_refund,'creditNoteId',p_credit_note,'journalId',p_journal,'duplicate',false);
end $refund$;
revoke all on function app.rw_vat_fixture_scope_v1(uuid,uuid,uuid,uuid,uuid),app.rw_vat_fixture_lines_v1(public.rw_checkout_quotes,bigint,uuid,boolean),app.rw_vat_fixture_gl_v1(public.rw_checkout_quotes,uuid,uuid,uuid,uuid,jsonb,bigint,uuid,text,date,uuid),public.rw_post_vat_sale_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid),public.rw_refund_vat_fixture_v1(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;
