-- Private manual evidence; review only. No production deployment or API grants.
-- Hashes identify evidence of completed handover/inspection, not automated proof.
create table app.rw_refund_physical_evidence_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,refund_id uuid not null,
 actor_id uuid not null,session_id uuid not null,amount_minor bigint not null check(amount_minor>0),
 draft_hash text not null check(draft_hash ~ '^[0-9a-f]{64}$'),
 evidence_ref text not null check(length(evidence_ref) between 8 and 120),
 cash_hash text not null check(cash_hash ~ '^[0-9a-f]{64}$'),
 stock_hash text not null check(stock_hash ~ '^[0-9a-f]{64}$' and cash_hash<>stock_hash),
 returned_items jsonb not null check(jsonb_typeof(returned_items)='array'),
 evidence_hash text not null check(evidence_hash ~ '^[0-9a-f]{64}$'),attested_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,branch_id,request_id),unique(tenant_id,refund_id),unique(tenant_id,evidence_ref),unique(tenant_id,cash_hash),unique(tenant_id,stock_hash),
 foreign key(tenant_id,branch_id,request_id) references public.rw_checkout_quotes(tenant_id,branch_id,request_id) on delete restrict);
alter table app.rw_refund_physical_evidence_v1 enable row level security;
revoke all on app.rw_refund_physical_evidence_v1 from public,anon,authenticated,service_role;
create trigger rw_refund_physical_immutable before update or delete on app.rw_refund_physical_evidence_v1 for each row execute function public.finance_accounting_forbid_audit_mutation();
create function app.rw_refund_attest_physical_core_v1(t uuid,b uuid,a uuid,ss uuid,req uuid,refund uuid,dh text,amount bigint,reference text,ch text,sh text,returned jsonb)
returns text language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $attest$
declare sess public.pos_sessions%rowtype;q public.rw_checkout_quotes%rowtype;e app.rw_refund_physical_evidence_v1%rowtype;items jsonb;h text;
begin
 if t is null or b is null or a is null or ss is null or req is null or refund is null or dh is null or dh !~ '^[0-9a-f]{64}$' or amount is null or amount<=0 or reference is null or length(btrim(reference)) not between 8 and 120 or ch is null or ch !~ '^[0-9a-f]{64}$' or sh is null or sh !~ '^[0-9a-f]{64}$' or ch=sh then raise exception 'RW_REFUND_PHYSICAL_EVIDENCE_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||t::text,0));
 perform 1 from public.tenants z where z.id=t and z.is_active for update;
 if not found then raise exception 'RW_REFUND_PHYSICAL_OWNER_REQUIRED';end if;
 perform 1 from public.pos_sessions z where z.id=ss and z.tenant_id=t and z.branch_id=b and z.user_id=a for share;
 sess:=app.rw_cash_current_scope_v1(t,b,a,ss);
 if sess.role<>'owner' then raise exception 'RW_REFUND_PHYSICAL_OWNER_REQUIRED';end if;
 perform 1 from public.user_branch_roles z join public.users_profiles u on u.id=z.user_id where z.tenant_id=t and z.branch_id=b and z.user_id=a and z.role::text='owner' and u.is_active for share of z,u;
 if not found then raise exception 'RW_REFUND_PHYSICAL_OWNER_REQUIRED';end if;
 select * into q from public.rw_checkout_quotes z where z.tenant_id=t and z.branch_id=b and z.request_id=req and z.actor_id=a and z.device_id=sess.device_id and z.shift_id=sess.shift_id for share;
 if not found or q.payable_minor is distinct from amount or q.vat_mode<>'exclusive' or q.vat_minor<=0 or q.discount_minor<>0 then raise exception 'RW_REFUND_PHYSICAL_SCOPE';end if;
 if public.rw_cash_reconcile_atomic_v1(t,b,a,ss,req)->>'status' is distinct from 'snapshot_paid' then raise exception 'RW_REFUND_PHYSICAL_SCOPE';end if;
 perform 1 from public.rw_cash_reversal_review_v1 z where z.tenant_id=t and z.branch_id=b and z.request_id=req and z.actor_id=a and z.order_id=q.order_id for share;
 if not found then raise exception 'RW_REFUND_PHYSICAL_SCOPE';end if;
 perform 1 from public.rw_checkout_quote_lines z where z.tenant_id=t and z.branch_id=b and z.request_id=req order by z.ingredient_id for share;
 select jsonb_agg(jsonb_build_object('ingredientId',z.ingredient_id,'pieces',z.base_quantity,'condition','resalable') order by z.ingredient_id) into items from public.rw_checkout_quote_lines z where z.tenant_id=t and z.branch_id=b and z.request_id=req;
 if items is null or returned is distinct from items then raise exception 'RW_REFUND_PHYSICAL_ITEMS_CONFLICT';end if;
 h:=encode(sha256(convert_to(jsonb_build_array(t,b,req,refund,a,ss,amount,dh,btrim(reference),ch,sh,items)::text,'UTF8')),'hex');
 select * into e from app.rw_refund_physical_evidence_v1 z where z.tenant_id=t and z.branch_id=b and z.request_id=req for share;
 if found then
  if e.evidence_hash is distinct from h then raise exception 'RW_REFUND_PHYSICAL_EVIDENCE_CONFLICT';end if;
 else
  insert into app.rw_refund_physical_evidence_v1(tenant_id,branch_id,request_id,refund_id,actor_id,session_id,amount_minor,draft_hash,evidence_ref,cash_hash,stock_hash,returned_items,evidence_hash)
  values(t,b,req,refund,a,ss,amount,dh,btrim(reference),ch,sh,items,h);
 end if;
 if sess.expires_at<=clock_timestamp() then raise exception 'RW_REFUND_PHYSICAL_OWNER_REQUIRED';end if;
 return h;
end $attest$;
create function app.rw_refund_require_physical_v1(t uuid,b uuid,req uuid,refund uuid,a uuid,dh text,amount bigint,reference text)
returns text language plpgsql volatile security invoker set search_path=pg_catalog,public,app as $verify$
declare e app.rw_refund_physical_evidence_v1%rowtype;q public.rw_checkout_quotes%rowtype;items jsonb;h text;
begin
 select * into e from app.rw_refund_physical_evidence_v1 z where z.tenant_id=t and z.branch_id=b and z.request_id=req for share;
 if not found or e.refund_id is distinct from refund or e.actor_id is distinct from a or e.draft_hash is distinct from dh or e.amount_minor is distinct from amount or e.evidence_ref is distinct from reference then raise exception 'RW_REFUND_PHYSICAL_EVIDENCE_REQUIRED';end if;
 select * into q from public.rw_checkout_quotes z where z.tenant_id=t and z.branch_id=b and z.request_id=req for share;
 if not found or q.actor_id is distinct from a or q.payable_minor is distinct from amount then raise exception 'RW_REFUND_PHYSICAL_EVIDENCE_REQUIRED';end if;
 select jsonb_agg(jsonb_build_object('ingredientId',z.ingredient_id,'pieces',z.base_quantity,'condition','resalable') order by z.ingredient_id) into items from public.rw_checkout_quote_lines z where z.tenant_id=t and z.branch_id=b and z.request_id=req;
 h:=encode(sha256(convert_to(jsonb_build_array(t,b,req,refund,a,e.session_id,amount,dh,reference,e.cash_hash,e.stock_hash,items)::text,'UTF8')),'hex');
 if items is null or items is distinct from e.returned_items or h is distinct from e.evidence_hash then raise exception 'RW_REFUND_PHYSICAL_EVIDENCE_CONFLICT';end if;
 return h;
end $verify$;
revoke all on function app.rw_refund_attest_physical_core_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,bigint,text,text,text,jsonb),app.rw_refund_require_physical_v1(uuid,uuid,uuid,uuid,uuid,text,bigint,text) from public,anon,authenticated,service_role;
