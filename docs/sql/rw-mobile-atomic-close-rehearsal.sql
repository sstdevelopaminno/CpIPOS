-- Disposable only; no production migration, grants, or cash ledger posting.
-- Take the same lock prefix as registration, sale and acknowledgement.
do $guard$ begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1'
 then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
end $guard$;
create table app.rw_mobile_close_receipt_rehearsal (
 tenant_id uuid not null,branch_id uuid not null,shift_id uuid not null,
 actor_id uuid not null,session_id uuid not null,device_id uuid not null,
 evidence jsonb not null,closed_at timestamptz not null,
 primary key(tenant_id,branch_id,shift_id)
);
alter table app.rw_mobile_close_receipt_rehearsal enable row level security;
revoke all on app.rw_mobile_close_receipt_rehearsal from public,anon,authenticated,service_role;

create function app.rw_mobile_atomic_close_rehearsal(t uuid,b uuid,a uuid,sid uuid,actual_minor bigint)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public,app set lock_timeout='3s' as $close$
declare s public.pos_sessions%rowtype;v jsonb;stamp timestamptz;
begin
 perform pg_advisory_xact_lock(hashtextextended('rw-checkout-lifecycle-v1:'||t::text,0));
 perform 1 from public.rw_checkout_release where tenant_id=t and branch_id=b and checkout_enabled and payment_enabled and not document_enabled and not print_enabled for share;
 if not found then raise exception 'RW_CHECKOUT_NOT_RELEASED';end if;
 perform 1 from public.tenants where id=t and is_active for update;
 perform 1 from public.branches where id=b and tenant_id=t and is_active for share;
 perform 1 from public.tenant_subscription_contracts where tenant_id=t for share;
 perform 1 from public.subscription_packages pkg where exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=t and c.package_id=pkg.id) order by pkg.id for share;
 perform 1 from public.tenant_data_lifecycle where tenant_id=t for share;
 perform 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b for share;
 perform 1 from public.pos_sessions where id=sid and tenant_id=t and branch_id=b and user_id=a for update;
 s:=app.rw_cash_current_scope_v1(t,b,a,sid);
 perform 1 from public.user_branch_roles where tenant_id=t and branch_id=b and user_id=a for share;
 perform 1 from public.users_profiles where id=a for share;
 perform 1 from public.branch_devices where id=s.device_id and tenant_id=t and branch_id=b for share;
 perform 1 from public.pos_user_device_scopes where tenant_id=t and branch_id=b and user_id=a for share;
 perform 1 from public.shifts where id=s.shift_id and tenant_id=t and branch_id=b for update;
 perform 1 from public.tenant_subscription_runtime where tenant_id=t for share;
 s:=app.rw_cash_current_scope_v1(t,b,a,sid);
 if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=t and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=t and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 v:=app.rw_mobile_shift_reconcile_rehearsal(t,b,a,sid,actual_minor);
 if not (v @> '{"cashMatches":true}') then raise exception 'RW_MOBILE_CLOSE_CASH_MISMATCH';end if;
 stamp:=clock_timestamp();
 update public.shifts set status='closed',closed_at=stamp,closed_by=a,closing_cash=actual_minor::numeric/100,expected_cash=(v->>'expectedMinor')::numeric/100,actual_cash=actual_minor::numeric/100
 where id=s.shift_id and tenant_id=t and branch_id=b and status='open' and opened_by=a and device_code=s.device_code;
 if not found then raise exception 'RW_MOBILE_CLOSE_CONFLICT';end if;
 update public.pos_sessions set shift_id=null where id=sid and tenant_id=t and branch_id=b and user_id=a and device_id=s.device_id and shift_id=s.shift_id;
 if not found then raise exception 'RW_MOBILE_CLOSE_BINDING_CONFLICT';end if;
 insert into app.rw_mobile_close_receipt_rehearsal values(t,b,s.shift_id,a,sid,s.device_id,v,stamp);
 return v||jsonb_build_object('readOnly',false,'closed',true,'closedAt',stamp);
end $close$;
revoke all on function app.rw_mobile_atomic_close_rehearsal(uuid,uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;
create function public.rw_mobile_atomic_close_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_actual_minor bigint)
returns jsonb language sql volatile security invoker set search_path=pg_catalog,public,app as $$
 select app.rw_mobile_atomic_close_rehearsal(p_tenant,p_branch,p_actor,p_session,p_actual_minor);
$$;
revoke all on function public.rw_mobile_atomic_close_v1(uuid,uuid,uuid,uuid,bigint) from public,anon,authenticated,service_role;

-- Read-only recovery after the atomic close committed but its response was lost.
-- No shift fallback: the requested historical ID is only a lookup key, and the
-- immutable receipt must match the same active actor/session/device and branch.
create function public.rw_mobile_close_receipt_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_shift uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $receipt$
declare s public.pos_sessions%rowtype;h public.shifts%rowtype;r app.rw_mobile_close_receipt_rehearsal%rowtype;v jsonb;
begin
 select * into s from public.pos_sessions where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and id=p_session and status='active' and revoked_at is null and expires_at>statement_timestamp();
 if not found or s.role<>'staff' or s.device_id is null or s.metadata->>'source' is distinct from 'mobile_counter_pilot'
 or p_shift is null or (s.shift_id is not null and s.shift_id<>p_shift)
 or not exists(select 1 from app.rw_mobile_shared_release_rehearsal x where x.tenant_id=p_tenant and x.branch_id=p_branch)
 or not exists(select 1 from public.tenants t join public.branches b on b.tenant_id=t.id join public.users_profiles u on u.id=p_actor where t.id=p_tenant and t.is_active and b.id=p_branch and b.is_active and u.is_active)
 or (select count(*) from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor)<>1
 or not exists(select 1 from public.user_branch_roles where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role::text='staff')
 or not exists(select 1 from public.branch_devices d where d.tenant_id=p_tenant and d.branch_id=p_branch and d.id=s.device_id and d.device_code=s.device_code and d.status='active' and d.is_active and not d.is_locked and d.metadata->'mobile_counter'='true'::jsonb)
 or (select count(*) from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor)<>1
 or not exists(select 1 from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and ((scope_mode='all_devices' and device_id is null) or (scope_mode='single_device' and device_id=s.device_id)))
 or not exists(select 1 from public.tenant_data_lifecycle where tenant_id=p_tenant and data_home='primary' and desired_data_home='primary' and lifecycle_status='active' and migration_status in ('idle','complete') and not access_locked and lock_reason is null)
 or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and lifecycle_status='active' and not access_locked and lock_reason is null and expires_at>statement_timestamp())
 or not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness')
 or (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>statement_timestamp()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages p on p.id=c.package_id where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>statement_timestamp()) and lower(trim(p.code))='custom' and c.currency='THB' and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb) and c.metadata->'mobile_counter_pilot'->'enabled'='true'::jsonb and jsonb_typeof(c.metadata->'mobile_counter_pilot'->'branch_ids')='array' and c.metadata->'mobile_counter_pilot'->'branch_ids' ? p_branch::text)
 then raise exception 'RW_MOBILE_RECEIPT_SCOPE_DENIED';end if;
 select * into h from public.shifts where tenant_id=p_tenant and branch_id=p_branch and id=p_shift and device_code=s.device_code and opened_by=p_actor and metadata->>'opened_via'='mobile_counter_pilot' and metadata->>'session_id'=p_session::text;
 if not found then raise exception 'RW_MOBILE_RECEIPT_SCOPE_DENIED';end if;
 select * into r from app.rw_mobile_close_receipt_rehearsal where tenant_id=p_tenant and branch_id=p_branch and shift_id=p_shift and actor_id=p_actor and session_id=p_session and device_id=s.device_id;
 if not found then return jsonb_build_object('status','unknown','shiftId',p_shift,'readOnly',true);end if;
 v:=r.evidence;
 if s.shift_id is not null or h.status is distinct from 'closed' or h.closed_at is distinct from r.closed_at or h.closed_by is distinct from p_actor
 or not coalesce(v @> '{"readOnly":true,"cashMatches":true,"closeAllowed":false,"differenceMinor":0}',false)
 or v->>'shiftId' is distinct from p_shift::text or h.actual_cash is null or h.expected_cash is distinct from h.actual_cash or h.closing_cash is distinct from h.actual_cash
 or v->'actualMinor' is distinct from to_jsonb(h.actual_cash*100) or v->'expectedMinor' is distinct from v->'actualMinor'
 or h.opening_cash is null or v->'openingMinor' is distinct from to_jsonb(h.opening_cash*100)
 or v->'cashSalesMinor' is distinct from to_jsonb((h.actual_cash-h.opening_cash)*100)
 or jsonb_typeof(v->'saleCount') is distinct from 'number'
 then raise exception 'RW_MOBILE_RECEIPT_EVIDENCE_CONFLICT';end if;
 return v||jsonb_build_object('status','closed','readOnly',true,'closed',true,'closedAt',r.closed_at);
end $receipt$;
revoke all on function public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
