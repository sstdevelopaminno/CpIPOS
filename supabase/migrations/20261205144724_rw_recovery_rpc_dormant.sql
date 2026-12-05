begin;
-- A5 recovery RPC review draft, NOT authorized to apply.
-- Must run in one transaction, AFTER registered dormant A1-A4.
-- Function bodies and new-table DDL are sourced from docs/sql/rw-cash-intent-reconciliation-fence-rehearsal.sql.
-- Deliberately excludes shared orders/payments/items and quote trigger changes.
-- NO EXECUTE grants, NO activation, NO finance/refund execution, NO shared changes.
-- A reviewed future activation must establish exclusive write fences, secure grants,
-- lifecycle serialization, operator authority and production reconciliation first.
set local lock_timeout='3s';
set local statement_timeout='30s';
do $preflight$
begin
 if to_regclass('public.rw_checkout_release') is null
 or to_regclass('public.rw_fiscal_issuance_candidate_v1') is null
 or to_regclass('public.rw_ap_gl_links') is null
 or to_regprocedure('public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)') is null
 then raise exception 'RW_RECOVERY_DORMANT_DEPENDENCIES';end if;
 if exists(select 1 from public.rw_checkout_release)
 or not exists(select 1 from pg_constraint where conrelid='public.rw_checkout_release'::regclass and conname='rw_checkout_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false')
 then raise exception 'RW_RECOVERY_REQUIRES_DORMANT_RELEASE';end if;
end $preflight$;

create table public.rw_cash_intents_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 actor_id uuid not null,session_id uuid not null,device_id uuid not null,shift_id uuid not null,
 payload jsonb not null check(jsonb_typeof(payload)='array' and jsonb_array_length(payload) between 1 and 100),
 expected_minor bigint not null check(expected_minor between 1 and 999999999999),
 received_minor bigint not null check(received_minor between expected_minor and 999999999999),
 price_mode text not null check(price_mode in ('retail','wholesale')),policy_id uuid not null,policy_revision text not null check(length(policy_revision) between 1 and 64),
 request_hash text not null check(request_hash ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default clock_timestamp(),
 resolved_at timestamptz,
 primary key(tenant_id,branch_id,request_id)
);
-- Keep resolved identities permanently; only one unresolved intent per device.
create unique index rw_cash_intents_one_device_v1 on public.rw_cash_intents_v1(tenant_id,branch_id,device_id) where resolved_at is null;
alter table public.rw_cash_intents_v1 enable row level security;
revoke all on public.rw_cash_intents_v1 from public,anon,authenticated,service_role;

-- Stable authorization and evidence lookup use the calling statement snapshot.
create function app.rw_cash_current_scope_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid)
returns public.pos_sessions language plpgsql stable security invoker set search_path=pg_catalog,public,app as $auth$
declare s public.pos_sessions%rowtype;
begin
 select * into s from public.pos_sessions where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and id=p_session and status='active' and revoked_at is null and expires_at>statement_timestamp();
 if not found or s.role not in ('owner','manager') or s.device_id is null or s.shift_id is null then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 if not exists(select 1 from public.tenants t join public.branches b on b.tenant_id=t.id join public.users_profiles u on u.id=p_actor where t.id=p_tenant and t.is_active and b.id=p_branch and b.is_active and u.is_active)
 or (select count(*) from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor)<>1
 or not exists(select 1 from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role::text=s.role)
 or not exists(select 1 from public.branch_devices where tenant_id=p_tenant and branch_id=p_branch and id=s.device_id and device_code=s.device_code and status='active' and is_active and not is_locked)
 or (select count(*) from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor)<>1
 or not exists(select 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and ((scope_mode='all_devices' and device_id is null) or (scope_mode='single_device' and device_id=s.device_id)))
 or not exists(select 1 from public.shifts where tenant_id=p_tenant and branch_id=p_branch and id=s.shift_id and device_code=s.device_code and status='open')
 or not exists(select 1 from public.tenant_data_lifecycle where tenant_id=p_tenant and data_home='primary' and desired_data_home='primary' and lifecycle_status='active' and migration_status in ('idle','complete') and not access_locked and lock_reason is null)
 or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and lifecycle_status='active' and not access_locked and lock_reason is null and expires_at>statement_timestamp())
 or not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness')
 or (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>statement_timestamp()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages p on p.id=c.package_id where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>statement_timestamp()) and lower(trim(p.code))='custom' and c.currency='THB' and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb))
 then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 return s;
end $auth$;

create function public.rw_cash_register_intent_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_lines jsonb,p_expected_minor bigint,p_received_minor bigint,p_price_mode text,p_policy uuid,p_policy_revision text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $reg$
declare s public.pos_sessions%rowtype;i public.rw_cash_intents_v1%rowtype;h text;
begin
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 -- Serialize registration with the same tenant/session locks as checkout, ACK and cancellation.
 perform 1 from public.rw_checkout_release where tenant_id=p_tenant and branch_id=p_branch and checkout_enabled and payment_enabled and not document_enabled and not print_enabled for share;
 if not found then raise exception 'RW_CHECKOUT_NOT_RELEASED';end if;
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 perform 1 from public.branches where id=p_branch and tenant_id=p_tenant and is_active for share;
 perform 1 from public.tenant_subscription_contracts where tenant_id=p_tenant for share;
 perform 1 from public.subscription_packages pkg where exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.package_id=pkg.id) order by pkg.id for share;
 perform 1 from public.tenant_data_lifecycle where tenant_id=p_tenant for share;
 perform 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 perform 1 from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 perform 1 from public.users_profiles where id=p_actor for share;
 perform 1 from public.branch_devices where id=s.device_id and tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 perform 1 from public.shifts where id=s.shift_id and tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.tenant_subscription_runtime where tenant_id=p_tenant for share;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 if p_request is null or p_policy is null or p_policy_revision is null or length(p_policy_revision) not between 1 and 64 or p_price_mode is null or p_price_mode not in ('retail','wholesale') or p_expected_minor is null or p_expected_minor not between 1 and 999999999999 or p_received_minor is null or p_received_minor not between p_expected_minor and 999999999999 or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'RW_INTENT_INVALID';end if;
 if jsonb_array_length(p_lines) not between 1 and 100 or octet_length(p_lines::text)>65536 then raise exception 'RW_INTENT_INVALID';end if;
 h:=encode(sha256(convert_to(jsonb_build_array(p_tenant,p_branch,p_actor,p_session,s.device_id,s.shift_id,p_request,p_lines,p_expected_minor,p_received_minor,p_price_mode,p_policy,p_policy_revision)::text,'UTF8')),'hex');
 select * into i from public.rw_cash_intents_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if found then
  if i.request_hash<>h then raise exception 'RW_INTENT_CONFLICT';end if;
  if i.resolved_at is not null then raise exception 'RW_INTENT_ALREADY_RESOLVED';end if;
  return jsonb_build_object('requestId',p_request,'registered',true,'duplicate',true);
 end if;
 if exists(select 1 from public.rw_cash_intents_v1 where tenant_id=p_tenant and branch_id=p_branch and device_id=s.device_id and resolved_at is null) then raise exception 'RW_INTENT_PENDING';end if;
 if exists(select 1 from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request) or exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id='rw-live:'||p_request::text) then raise exception 'RW_INTENT_CONFLICT';end if;
 insert into public.rw_cash_intents_v1(tenant_id,branch_id,request_id,actor_id,session_id,device_id,shift_id,payload,expected_minor,received_minor,price_mode,policy_id,policy_revision,request_hash)
 values(p_tenant,p_branch,p_request,p_actor,p_session,s.device_id,s.shift_id,p_lines,p_expected_minor,p_received_minor,p_price_mode,p_policy,p_policy_revision,h);
 return jsonb_build_object('requestId',p_request,'registered',true,'duplicate',false);
end $reg$;

-- Append-only evidence for owner-attested uncommitted cancellation.
create table public.rw_cash_cancel_audit_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,actor_id uuid not null,session_id uuid not null,device_id uuid not null,shift_id uuid not null,
 request_hash text not null,reason text not null check(length(btrim(reason)) between 8 and 240),
 cash_disposition text not null check(cash_disposition in ('not_received','returned_in_full')),
 created_at timestamptz not null,
 primary key(tenant_id,branch_id,request_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_cash_intents_v1 on delete restrict
);
alter table public.rw_cash_cancel_audit_v1 enable row level security;
revoke all on public.rw_cash_cancel_audit_v1 from public,anon,authenticated,service_role;

create function public.rw_cash_reconcile_atomic_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $status$
declare s public.pos_sessions%rowtype;i public.rw_cash_intents_v1%rowtype;q public.rw_checkout_quotes%rowtype;t public.rw_checkout_tenders%rowtype;
 unknown_result jsonb:=jsonb_build_object('status','unknown','requestId',p_request);review_result jsonb:=jsonb_build_object('status','review_required','requestId',p_request);tender jsonb;
begin
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 select * into i from public.rw_cash_intents_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and device_id=s.device_id;
 if not found then return unknown_result;end if;
 if exists(select 1 from public.rw_cash_cancel_audit_v1 c where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_id=p_request) then
  if i.resolved_at is not null and exists(select 1 from public.rw_cash_cancel_audit_v1 c where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_id=p_request and c.request_hash=i.request_hash and c.created_at=i.resolved_at) and not exists(select 1 from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request) and not exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id='rw-live:'||p_request::text) then return jsonb_build_object('status','cancelled_uncommitted','requestId',p_request);end if;
  return review_result;
 end if;
 select * into q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found then
  if exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id='rw-live:'||p_request::text) then return review_result;end if;
  return jsonb_build_object('status','registered_unknown','requestId',p_request);
 end if;
 select * into t from public.rw_checkout_tenders where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found then return review_result;end if;
 tender:=jsonb_build_object('cashReceivedMinor',i.received_minor,'changeMinor',i.received_minor-i.expected_minor,'lines',jsonb_build_array(jsonb_build_object('method','cash','amountMinor',i.expected_minor)));
 if i.request_hash<>encode(sha256(convert_to(jsonb_build_array(i.tenant_id,i.branch_id,i.actor_id,i.session_id,i.device_id,i.shift_id,i.request_id,i.payload,i.expected_minor,i.received_minor,i.price_mode,i.policy_id,i.policy_revision)::text,'UTF8')),'hex')
 or q.request_hash<>i.request_hash or q.actor_id<>i.actor_id or q.device_id<>i.device_id or q.session_id<>i.session_id or q.shift_id<>i.shift_id or q.payload is distinct from i.payload or q.price_mode<>i.price_mode or q.policy_id<>i.policy_id or q.policy_revision<>i.policy_revision
 or q.vat_mode<>'disabled' or q.rate_bps<>0 or q.gross_minor<>i.expected_minor or q.net_minor<>i.expected_minor or q.payable_minor<>i.expected_minor or q.discount_minor<>0 or q.vat_minor<>0
 or t.payment_group_key<>'rw-live-cash:'||p_request::text or t.cash_minor<>i.expected_minor or t.transfer_minor<>0 or t.received_minor<>i.received_minor or t.change_minor<>i.received_minor-i.expected_minor or t.snapshot is distinct from tender or t.tender_hash<>encode(sha256(convert_to(tender::text,'UTF8')),'hex')
 or not exists(select 1 from public.rw_checkout_document_identity x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request and x.buyer_snapshot is null and x.identity_hash=encode(sha256(convert_to(jsonb_build_array(x.seller_snapshot,x.buyer_snapshot,x.item_snapshot)::text,'UTF8')),'hex'))
 or not exists(select 1 from public.orders o where o.id=q.order_id and o.tenant_id=p_tenant and o.branch_id=p_branch and o.request_id='rw-live:'||p_request::text and o.status='completed' and o.pos_session_id=i.session_id and o.cashier_user_id=i.actor_id and o.shift_id=i.shift_id and o.grand_total*100=i.expected_minor and o.paid_total*100=i.expected_minor and o.tax_total=0 and o.cash_received*100=i.received_minor and o.change_amount*100=t.change_minor and o.metadata->'rw_fiscal_snapshot'=q.fiscal_snapshot)
 or (select count(*) from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id)<>1
 or not exists(select 1 from public.payments x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id and x.method='cash' and x.amount*100=i.expected_minor and x.request_group_id=t.payment_group_key and x.pos_session_id=i.session_id and x.shift_id=i.shift_id and x.status='paid')
 or (select count(*) from public.rw_checkout_quote_lines x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.request_id=p_request)<>jsonb_array_length(i.payload)
 or (select count(*) from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id)<>jsonb_array_length(i.payload)
 or (select count(*) from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=q.order_id and x.movement_type='sale_deduction')<>jsonb_array_length(i.payload)
 or exists(select 1 from public.rw_checkout_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=p_request and
 ((select count(*) from public.order_items x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.order_id=q.order_id and x.product_id=l.product_id and x.quantity=l.base_quantity and x.unit_price*100=l.unit_minor and x.line_total*100=l.gross_minor)<>1
 or (select count(*) from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=q.order_id and x.ingredient_id=l.ingredient_id and x.movement_type='sale_deduction' and x.quantity_delta=-l.base_quantity)<>1))
 then return review_result;end if;
 return jsonb_build_object('status','snapshot_paid','requestId',p_request,'orderId',q.order_id,'paidMinor',i.expected_minor,'receivedMinor',i.received_minor,'changeMinor',t.change_minor);
end $status$;

-- Discovery of unacknowledged IDs even after localStorage loss. No other actor/device.
create function public.rw_cash_pending_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $pending$
declare s public.pos_sessions%rowtype;
begin
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 return coalesce((select jsonb_agg(jsonb_build_object('requestId',i.request_id,'createdAt',i.created_at)) from public.rw_cash_intents_v1 i where i.tenant_id=p_tenant and i.branch_id=p_branch and i.actor_id=p_actor and i.device_id=s.device_id and i.resolved_at is null),'[]'::jsonb);
end $pending$;

create table public.rw_cash_resolution_audit_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,
 actor_id uuid not null,session_id uuid not null,device_id uuid not null,shift_id uuid not null,
 order_id uuid not null,request_hash text not null,
 evidence jsonb not null check(jsonb_typeof(evidence)='object'),
 resolved_at timestamptz not null,reason text not null check(reason='paid_operator_ack'),
 primary key(tenant_id,branch_id,request_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_cash_intents_v1 on delete restrict
);
alter table public.rw_cash_resolution_audit_v1 enable row level security;
revoke all on public.rw_cash_resolution_audit_v1 from public,anon,authenticated,service_role;
create function public.rw_cash_ack_paid_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_order uuid,p_paid bigint,p_received bigint,p_change bigint)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $ack$
declare s public.pos_sessions%rowtype;i public.rw_cash_intents_v1%rowtype;v jsonb;stamp timestamptz;prior public.rw_cash_resolution_audit_v1%rowtype;
begin
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 -- Match writer's tenant/session lock order; full lifecycle concurrency remains a release gate.
 perform 1 from public.rw_checkout_release where tenant_id=p_tenant and branch_id=p_branch and checkout_enabled and payment_enabled and not document_enabled and not print_enabled for share;
 if not found then raise exception 'RW_CHECKOUT_NOT_RELEASED';end if;
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 perform 1 from public.branches where id=p_branch and tenant_id=p_tenant and is_active for share;
 perform 1 from public.tenant_subscription_contracts where tenant_id=p_tenant for share;
 perform 1 from public.subscription_packages pkg where exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.package_id=pkg.id) order by pkg.id for share;
 perform 1 from public.tenant_data_lifecycle where tenant_id=p_tenant for share;
 perform 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 perform 1 from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 perform 1 from public.users_profiles where id=p_actor for share;
 perform 1 from public.branch_devices where id=s.device_id and tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 perform 1 from public.shifts where id=s.shift_id and tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.tenant_subscription_runtime where tenant_id=p_tenant for share;
 -- Re-evaluate all authorization after the lock waits.
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 select * into i from public.rw_cash_intents_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and device_id=s.device_id for update;
 if not found then raise exception 'RW_ACK_NOT_CONFIRMED';end if;
 -- Explicit operator acknowledgement of exact evidence, never just an HTTP success.
 v:=public.rw_cash_reconcile_atomic_v1(p_tenant,p_branch,p_actor,p_session,p_request);
 if v->>'status' is distinct from 'snapshot_paid' or p_order is null or p_paid is null or p_received is null or p_change is null or not(v @> jsonb_build_object('orderId',p_order,'paidMinor',p_paid,'receivedMinor',p_received,'changeMinor',p_change)) then raise exception 'RW_ACK_NOT_CONFIRMED';end if;
 if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 if i.resolved_at is not null then
  select * into prior from public.rw_cash_resolution_audit_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
  if not found or prior.resolved_at<>i.resolved_at or prior.request_hash<>i.request_hash or prior.evidence is distinct from v then raise exception 'RW_ACK_AUDIT_CONFLICT';end if;
  return v||jsonb_build_object('status','acknowledged_paid','resolvedAt',prior.resolved_at,'duplicate',true);
 end if;
 stamp:=clock_timestamp();
 insert into public.rw_cash_resolution_audit_v1 values(p_tenant,p_branch,p_request,p_actor,p_session,s.device_id,s.shift_id,p_order,i.request_hash,v,stamp,'paid_operator_ack');
 update public.rw_cash_intents_v1 set resolved_at=stamp where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and resolved_at is null;
 if not found then raise exception 'RW_ACK_AUDIT_CONFLICT';end if;
 return v||jsonb_build_object('status','acknowledged_paid','resolvedAt',stamp,'duplicate',false);
end $ack$;
revoke all on function public.rw_cash_ack_paid_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,bigint) from public,anon,authenticated,service_role;

create function public.rw_cash_cancel_uncommitted_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_reason text,p_disposition text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $cancel$
declare s public.pos_sessions%rowtype;i public.rw_cash_intents_v1%rowtype;prior public.rw_cash_cancel_audit_v1%rowtype;v jsonb;stamp timestamptz;
begin
 if p_reason is null or length(btrim(p_reason)) not between 8 and 240 or p_disposition is null or p_disposition not in ('not_received','returned_in_full') then raise exception 'RW_CANCEL_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 -- Match writer's tenant/session lock order; full lifecycle concurrency remains a release gate.
 perform 1 from public.rw_checkout_release where tenant_id=p_tenant and branch_id=p_branch and checkout_enabled and payment_enabled and not document_enabled and not print_enabled for share;
 if not found then raise exception 'RW_CHECKOUT_NOT_RELEASED';end if;
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 perform 1 from public.branches where id=p_branch and tenant_id=p_tenant and is_active for share;
 perform 1 from public.tenant_subscription_contracts where tenant_id=p_tenant for share;
 perform 1 from public.subscription_packages pkg where exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.package_id=pkg.id) order by pkg.id for share;
 perform 1 from public.tenant_data_lifecycle where tenant_id=p_tenant for share;
 perform 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 perform 1 from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 perform 1 from public.users_profiles where id=p_actor for share;
 perform 1 from public.branch_devices where id=s.device_id and tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 perform 1 from public.shifts where id=s.shift_id and tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.tenant_subscription_runtime where tenant_id=p_tenant for share;

 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 if s.role<>'owner' then raise exception 'RW_CANCEL_OWNER_REQUIRED';end if;
 select * into i from public.rw_cash_intents_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and device_id=s.device_id for update;
 if not found then raise exception 'RW_CANCEL_NOT_CONFIRMED';end if;
 if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 v:=public.rw_cash_reconcile_atomic_v1(p_tenant,p_branch,p_actor,p_session,p_request);
 if v->>'status'='cancelled_uncommitted' then
  select * into prior from public.rw_cash_cancel_audit_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
  if not found or prior.reason<>btrim(p_reason) or prior.cash_disposition<>p_disposition then raise exception 'RW_CANCEL_CONFLICT';end if;
  return v||jsonb_build_object('duplicate',true,'resolvedAt',prior.created_at);
 end if;
 if i.resolved_at is not null or v->>'status' is distinct from 'registered_unknown' then raise exception 'RW_CANCEL_NOT_CONFIRMED';end if;

 stamp:=clock_timestamp();
 insert into public.rw_cash_cancel_audit_v1 values(p_tenant,p_branch,p_request,p_actor,p_session,s.device_id,s.shift_id,i.request_hash,btrim(p_reason),p_disposition,stamp);
 update public.rw_cash_intents_v1 set resolved_at=stamp where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and resolved_at is null;
 if not found then raise exception 'RW_CANCEL_CONFLICT';end if;
 return jsonb_build_object('status','cancelled_uncommitted','requestId',p_request,'duplicate',false,'resolvedAt',stamp);
end $cancel$;
revoke all on function public.rw_cash_cancel_uncommitted_v1(uuid,uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;

-- Paid reversal request is audit evidence only, never a refund or stock/GL write.
create table public.rw_cash_reversal_review_v1(
 tenant_id uuid not null,branch_id uuid not null,request_id uuid not null,order_id uuid not null,
 actor_id uuid not null,session_id uuid not null,device_id uuid not null,shift_id uuid not null,
 reason text not null check(length(btrim(reason)) between 8 and 240),evidence jsonb not null check(jsonb_typeof(evidence)='object'),created_at timestamptz not null,
 primary key(tenant_id,branch_id,request_id),
 foreign key(tenant_id,branch_id,request_id) references public.rw_cash_intents_v1 on delete restrict
);
alter table public.rw_cash_reversal_review_v1 enable row level security;
revoke all on public.rw_cash_reversal_review_v1 from public,anon,authenticated,service_role;
create function public.rw_cash_request_reversal_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid,p_order uuid,p_reason text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $review$
declare s public.pos_sessions%rowtype;i public.rw_cash_intents_v1%rowtype;v jsonb;prior public.rw_cash_reversal_review_v1%rowtype;stamp timestamptz;
begin
 if p_reason is null or length(btrim(p_reason)) not between 8 and 240 or p_order is null then raise exception 'RW_REVERSAL_INVALID';end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||p_tenant::text,0));
 -- Match writer's tenant/session lock order; full lifecycle concurrency remains a release gate.
 perform 1 from public.rw_checkout_release where tenant_id=p_tenant and branch_id=p_branch and checkout_enabled and payment_enabled and not document_enabled and not print_enabled for share;
 if not found then raise exception 'RW_CHECKOUT_NOT_RELEASED';end if;
 perform 1 from public.tenants where id=p_tenant and is_active for update;
 perform 1 from public.branches where id=p_branch and tenant_id=p_tenant and is_active for share;
 perform 1 from public.tenant_subscription_contracts where tenant_id=p_tenant for share;
 perform 1 from public.subscription_packages pkg where exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.package_id=pkg.id) order by pkg.id for share;
 perform 1 from public.tenant_data_lifecycle where tenant_id=p_tenant for share;
 perform 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 perform 1 from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 perform 1 from public.users_profiles where id=p_actor for share;
 perform 1 from public.branch_devices where id=s.device_id and tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor for share;
 perform 1 from public.shifts where id=s.shift_id and tenant_id=p_tenant and branch_id=p_branch for share;
 perform 1 from public.tenant_subscription_runtime where tenant_id=p_tenant for share;

 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 if s.role<>'owner' then raise exception 'RW_REVERSAL_OWNER_REQUIRED';end if;
 select * into i from public.rw_cash_intents_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and device_id=s.device_id for update;
 if not found then raise exception 'RW_REVERSAL_NOT_CONFIRMED';end if;
 v:=public.rw_cash_reconcile_atomic_v1(p_tenant,p_branch,p_actor,p_session,p_request);
 if v->>'status' is distinct from 'snapshot_paid' or v->>'orderId' is distinct from p_order::text then raise exception 'RW_REVERSAL_NOT_CONFIRMED';end if;
 if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 select * into prior from public.rw_cash_reversal_review_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if found then
  if prior.reason<>btrim(p_reason) or prior.evidence is distinct from v then raise exception 'RW_REVERSAL_CONFLICT';end if;
  return jsonb_build_object('status','reversal_review_required','requestId',p_request,'orderId',p_order,'duplicate',true,'createdAt',prior.created_at);
 end if;
 stamp:=clock_timestamp();
 insert into public.rw_cash_reversal_review_v1 values(p_tenant,p_branch,p_request,p_order,p_actor,p_session,s.device_id,s.shift_id,btrim(p_reason),v,stamp);
 return jsonb_build_object('status','reversal_review_required','requestId',p_request,'orderId',p_order,'duplicate',false,'createdAt',stamp);
end $review$;
revoke all on function public.rw_cash_request_reversal_v1(uuid,uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;

-- Full-sale compensation planning only. Do not post cash, stock or GL until
-- an independently verified original journal, return inspection and authorized
-- refund execution contract exist. No new sales writer or fabricated journal.
create function public.rw_cash_compensation_plan_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $plan$
declare s public.pos_sessions%rowtype;q public.rw_checkout_quotes%rowtype;r public.rw_cash_reversal_review_v1%rowtype;v jsonb;n bigint;gross numeric;net numeric;tax numeric;due numeric;cogs numeric;items jsonb;proposal jsonb;
begin
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);
 if s.role<>'owner' then raise exception 'RW_REVERSAL_OWNER_REQUIRED';end if;
 v:=public.rw_cash_reconcile_atomic_v1(p_tenant,p_branch,p_actor,p_session,p_request);
 if v->>'status' is distinct from 'snapshot_paid' then raise exception 'RW_COMPENSATION_NOT_CONFIRMED';end if;
 select * into r from public.rw_cash_reversal_review_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and device_id=s.device_id;
 if not found or r.evidence is distinct from v then raise exception 'RW_COMPENSATION_REVIEW_REQUIRED';end if;
 select * into strict q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if r.order_id<>q.order_id or q.vat_mode<>'disabled' or q.discount_minor<>0 then raise exception 'RW_COMPENSATION_UNSUPPORTED';end if;
 select count(*),sum(l.gross_minor),sum(l.net_minor),sum(l.vat_minor),sum(l.payable_minor),sum(l.cogs_minor),
 jsonb_agg(jsonb_build_object('productId',l.product_id,'ingredientId',l.ingredient_id,'returnPieces',l.base_quantity,'originalCogsMinor',l.cogs_minor) order by l.product_id)
 into n,gross,net,tax,due,cogs,items from public.rw_checkout_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=p_request;
 if n<>jsonb_array_length(q.payload) or gross is distinct from q.gross_minor::numeric or net is distinct from q.net_minor::numeric or tax is distinct from q.vat_minor::numeric or due is distinct from q.payable_minor::numeric or cogs is null or cogs not between 0 and 999999999999
 or exists(select 1 from public.rw_checkout_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=p_request and (l.line_discount_minor<>0 or l.bill_discount_minor<>0 or l.net_minor<>l.gross_minor or l.vat_minor<>0))
 or (select count(distinct l.ingredient_id) from public.rw_checkout_quote_lines l where l.tenant_id=p_tenant and l.branch_id=p_branch and l.request_id=p_request)<>n
 or exists(select 1 from public.stock_movements x where x.tenant_id=p_tenant and x.branch_id=p_branch and x.ref_table='orders' and x.ref_id=q.order_id and x.movement_type<>'sale_deduction')
 then raise exception 'RW_COMPENSATION_EVIDENCE_CONFLICT';end if;
 proposal:=jsonb_build_object('requestId',p_request,'orderId',q.order_id,'refundMinor',due,'netRevenueMinor',net,'vatMinor',tax,'originalCogsMinor',cogs,'stockReturns',items,'proposedDebitMinor',due+cogs,'proposedCreditMinor',due+cogs,
 'status','compensation_review_required','executionAllowed',false,'physicalReturnVerified',false,'originalFinanceJournalVerified',false,'financePostingAllowed',false,'cashRefundRecorded',false,'stockRestored',false);
 return proposal||jsonb_build_object('planHash',encode(sha256(convert_to(proposal::text,'UTF8')),'hex'));
end $plan$;
revoke all on function public.rw_cash_compensation_plan_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Owner-level writes remain impossible even in the absence of API privileges.
alter table public.rw_cash_intents_v1 add constraint rw_recovery_install_empty_fence check(false);
alter table public.rw_cash_cancel_audit_v1 add constraint rw_recovery_install_empty_fence check(false);
alter table public.rw_cash_resolution_audit_v1 add constraint rw_recovery_install_empty_fence check(false);
alter table public.rw_cash_reversal_review_v1 add constraint rw_recovery_install_empty_fence check(false);
revoke all on function app.rw_cash_current_scope_v1(uuid,uuid,uuid,uuid),
 public.rw_cash_register_intent_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text),
 public.rw_cash_reconcile_atomic_v1(uuid,uuid,uuid,uuid,uuid),
 public.rw_cash_pending_v1(uuid,uuid,uuid,uuid),
 public.rw_cash_ack_paid_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,bigint),
 public.rw_cash_cancel_uncommitted_v1(uuid,uuid,uuid,uuid,uuid,text,text),
 public.rw_cash_request_reversal_v1(uuid,uuid,uuid,uuid,uuid,uuid,text),
 public.rw_cash_compensation_plan_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
commit;
