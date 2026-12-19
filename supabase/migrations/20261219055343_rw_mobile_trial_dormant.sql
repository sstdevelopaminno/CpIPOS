begin;
-- A7 REVIEW ONLY; requires exact dormant A1-A6. No authorization to apply.
set local lock_timeout='3s';
set local statement_timeout='30s';
-- Review-only A7 boundary candidate. Do not apply on Primary.
-- New-sale authorization only: does not authorize paid-recovery, receipt
-- reads after close, shift opening or any SQL writer. A1-A6 untouched.
-- Database-side clock; no client-supplied eligibility timestamp or branch grant.
create function app.rw_mobile_trial_new_sale_eligible_v1(
 p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid
) returns boolean language sql volatile security invoker
set search_path=pg_catalog,public,app as $trial$
 with at_time as materialized (select clock_timestamp() as stamp),
 current_contracts as materialized (
  select c.* from public.tenant_subscription_contracts c,at_time a
  where c.tenant_id=p_tenant and c.status::text in ('active','trial')
    and (c.ended_at is null or c.ended_at>a.stamp)
 )
 select
 (select count(*) from current_contracts)=1
 and exists(
  select 1 from current_contracts c
  join public.subscription_packages pkg on pkg.id=c.package_id
  join public.tenants t on t.id=c.tenant_id and t.is_active
  join public.branches b on b.tenant_id=t.id and b.id=p_branch and b.is_active
  join public.tenant_data_lifecycle l on l.tenant_id=t.id
  join public.tenant_subscription_runtime r on r.tenant_id=t.id
  join public.pos_sessions s on s.tenant_id=t.id and s.branch_id=b.id and s.id=p_session and s.user_id=p_actor
  join public.users_profiles u on u.id=s.user_id and u.is_active
  join public.branch_devices d on d.tenant_id=t.id and d.branch_id=b.id and d.id=s.device_id and d.device_code=s.device_code
  join public.shifts h on h.tenant_id=t.id and h.branch_id=b.id and h.id=s.shift_id and h.device_code=s.device_code
  cross join at_time a
  where c.status::text='trial' and c.amount_per_cycle=0 and c.currency='THB'
   and c.started_at<=a.stamp and c.ended_at>a.stamp
   and lower(trim(pkg.code))='custom'
   and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
   and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb)
   and c.metadata->'mobile_counter_pilot'->'enabled'='true'::jsonb
   and c.metadata->'mobile_counter_pilot'->'trial_sales_enabled'='true'::jsonb
   and jsonb_typeof(c.metadata->'mobile_counter_pilot'->'branch_ids')='array'
   and c.metadata->'mobile_counter_pilot'->'branch_ids' ? p_branch::text
   and l.lifecycle_status::text='trial' and l.data_home::text='primary' and l.desired_data_home::text='primary'
   and l.migration_status::text in ('idle','complete') and l.access_locked=false and l.lock_reason is null
   and l.payment_review_status::text='none' and l.trial_expires_at=c.ended_at
   and r.lifecycle_status::text='trial' and r.access_locked=false and r.lock_reason is null
   and r.expires_at=c.ended_at and r.expires_at>a.stamp
   and s.role::text='staff' and s.status::text='active' and s.revoked_at is null and s.expires_at>a.stamp
   and s.metadata->>'source'='mobile_counter_pilot'
   and d.status::text='active' and d.is_active and not d.is_locked and d.metadata->'mobile_counter'='true'::jsonb
   and h.status::text='open' and h.opened_by=p_actor and h.metadata->>'opened_via'='mobile_counter_pilot'
   and h.metadata->>'session_id'=p_session::text
   and (select count(*) from public.user_branch_roles br where br.tenant_id=t.id and br.branch_id=b.id and br.user_id=p_actor)=1
   and exists(select 1 from public.user_branch_roles br where br.tenant_id=t.id and br.branch_id=b.id and br.user_id=p_actor and br.role::text='staff')
   and (select count(*) from public.pos_user_device_scopes ds where ds.tenant_id=t.id and ds.branch_id=b.id and ds.user_id=p_actor)=1
   and exists(select 1 from public.pos_user_device_scopes ds where ds.tenant_id=t.id and ds.branch_id=b.id and ds.user_id=p_actor
    and ((ds.scope_mode::text='single_device' and ds.device_id=d.id) or (ds.scope_mode::text='all_devices' and ds.device_id is null)))
   and exists(select 1 from public.rw_live_branch_release x where x.tenant_id=t.id and x.branch_id=b.id and x.stage::text='readiness')
   and exists(select 1 from app.rw_mobile_shared_release_v1 x where x.tenant_id=t.id and x.branch_id=b.id)
   and exists(select 1 from public.rw_checkout_release x where x.tenant_id=t.id and x.branch_id=b.id and x.checkout_enabled and x.payment_enabled and not x.document_enabled and not x.print_enabled)
 );
$trial$;
revoke all on function app.rw_mobile_trial_new_sale_eligible_v1(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- REVIEW ONLY: A7 new-sale writer integration, after A1-A6 and A7 helper.
-- Recovery, acknowledgement, historical replay and shift-close remain separate
-- release blockers. This must never enable production or grant EXECUTE.
do $patch$
declare sig regprocedure:='public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)'::regprocedure;
 src text; acl aclitem[]; ownerid oid; old_anchor text; new_anchor text; expected_count int;
begin
 if not exists(select 1 from pg_constraint where conrelid='public.rw_checkout_release'::regclass and conname='rw_checkout_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false')
 or exists(select 1 from public.rw_checkout_release)
 or exists(select 1 from app.rw_mobile_shared_release_v1)
 or not exists(select 1 from pg_constraint where conrelid='app.rw_mobile_shared_release_v1'::regclass and conname='rw_mobile_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false')
 then raise exception 'RW_TRIAL_WRITER_REQUIRES_DORMANT_RELEASE';end if;
 select pg_get_functiondef(oid),proacl,proowner into strict src,acl,ownerid from pg_proc where oid=sig and not prosecdef;
 old_anchor:=$a$declare s public.pos_sessions%rowtype;$a$;
 new_anchor:=$b$declare trial_path boolean:=false; s public.pos_sessions%rowtype;$b$;
 expected_count:=1;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>expected_count then raise exception 'RW_TRIAL_WRITER_SOURCE_DRIFT';end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$if (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp()))
 then raise exception 'RW_LIVE_CONTRACT_DENIED';end if;$a$;
 new_anchor:=$b$if not trial_path and ((select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp()))
 ) then raise exception 'RW_LIVE_CONTRACT_DENIED';end if;$b$;
 expected_count:=1;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>expected_count then raise exception 'RW_TRIAL_WRITER_SOURCE_DRIFT';end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$perform 1 from public.tenant_data_lifecycle where tenant_id=p_tenant and data_home='primary' and desired_data_home='primary' and lifecycle_status='active' and migration_status in ('idle','complete') and not access_locked and lock_reason is null for share;$a$;
 new_anchor:=$b$perform 1 from public.tenant_data_lifecycle where tenant_id=p_tenant and data_home='primary' and desired_data_home='primary' and ((not trial_path and lifecycle_status='active') or (trial_path and lifecycle_status='trial')) and migration_status in ('idle','complete') and not access_locked and lock_reason is null for share;$b$;
 expected_count:=1;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>expected_count then raise exception 'RW_TRIAL_WRITER_SOURCE_DRIFT';end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$perform 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and lifecycle_status='active' and not access_locked and lock_reason is null and expires_at>clock_timestamp() for share;$a$;
 new_anchor:=$b$perform 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and ((not trial_path and lifecycle_status='active') or (trial_path and lifecycle_status='trial')) and not access_locked and lock_reason is null and expires_at>clock_timestamp() for share;$b$;
 expected_count:=1;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>expected_count then raise exception 'RW_TRIAL_WRITER_SOURCE_DRIFT';end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$if not found then raise exception 'RW_LIVE_SUBSCRIPTION_DENIED';end if;$a$;
 new_anchor:=$b$if not found then raise exception 'RW_LIVE_SUBSCRIPTION_DENIED';end if;
 if trial_path and not app.rw_mobile_trial_new_sale_eligible_v1(p_tenant,p_branch,p_actor,p_session) then raise exception 'RW_LIVE_AUTHORIZATION_EXPIRED';end if;$b$;
 expected_count:=1;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>expected_count then raise exception 'RW_TRIAL_WRITER_SOURCE_DRIFT';end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_LIVE_AUTHORIZATION_EXPIRED';end if;$a$;
 new_anchor:=$b$if trial_path then
  if not app.rw_mobile_trial_new_sale_eligible_v1(p_tenant,p_branch,p_actor,p_session) then raise exception 'RW_LIVE_AUTHORIZATION_EXPIRED';end if;
 else
  if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_LIVE_AUTHORIZATION_EXPIRED';end if;
 end if;$b$;
 expected_count:=2;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>expected_count then raise exception 'RW_TRIAL_WRITER_SOURCE_DRIFT';end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$perform app.rw_mobile_checkout_actor_v1(p_tenant,p_branch,p_actor,p_session);$a$;
 new_anchor:=$b$if not trial_path then perform app.rw_mobile_checkout_actor_v1(p_tenant,p_branch,p_actor,p_session); end if;$b$;
 expected_count:=2;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>expected_count then raise exception 'RW_TRIAL_WRITER_SOURCE_DRIFT';end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$if not trial_path then perform app.rw_mobile_checkout_actor_v1(p_tenant,p_branch,p_actor,p_session); end if;$a$;
 new_anchor:=$b$trial_path:=app.rw_mobile_trial_new_sale_eligible_v1(p_tenant,p_branch,p_actor,p_session);
 if trial_path then
  perform 1 from app.rw_mobile_shared_release_v1 where tenant_id=p_tenant and branch_id=p_branch for share;
  if not found then raise exception 'RW_MOBILE_SCOPE_DENIED';end if;
 else
  perform app.rw_mobile_checkout_actor_v1(p_tenant,p_branch,p_actor,p_session);
 end if;$b$;
 -- Only the first actor boundary initializes trial_path; the final boundary
 -- must never re-classify a failed/expired trial as a paid transaction.
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>2 then raise exception 'RW_TRIAL_WRITER_ACTOR_DRIFT';end if;
 src:=overlay(src placing new_anchor from strpos(src,old_anchor) for length(old_anchor));
 execute src;
 if exists(select 1 from pg_proc where oid=sig and (proacl is distinct from acl or proowner<>ownerid or prosecdef))
 or has_function_privilege('service_role',sig,'execute') or has_function_privilege('authenticated',sig,'execute') or has_function_privilege('anon',sig,'execute') then raise exception 'RW_TRIAL_WRITER_ACL_DRIFT';end if;
end $patch$;

-- Review-only closed shift eligibility. Not a financial writer.
create function app.rw_mobile_trial_closed_shift_eligible_v1(
 p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_shift uuid
) returns boolean language sql volatile security invoker
set search_path=pg_catalog,public,app as $trial$
 with at_time as materialized (select clock_timestamp() as stamp),
 current_contracts as materialized (
  select c.* from public.tenant_subscription_contracts c,at_time a
  where c.tenant_id=p_tenant and c.status::text in ('active','trial')
    and (c.ended_at is null or c.ended_at>a.stamp)
 )
 select
 (select count(*) from current_contracts)=1
 and exists(
  select 1 from current_contracts c
  join public.subscription_packages pkg on pkg.id=c.package_id
  join public.tenants t on t.id=c.tenant_id and t.is_active
  join public.branches b on b.tenant_id=t.id and b.id=p_branch and b.is_active
  join public.tenant_data_lifecycle l on l.tenant_id=t.id
  join public.tenant_subscription_runtime r on r.tenant_id=t.id
  join public.pos_sessions s on s.tenant_id=t.id and s.branch_id=b.id and s.id=p_session and s.user_id=p_actor
  join public.users_profiles u on u.id=s.user_id and u.is_active
  join public.branch_devices d on d.tenant_id=t.id and d.branch_id=b.id and d.id=s.device_id and d.device_code=s.device_code
  join public.shifts h on h.tenant_id=t.id and h.branch_id=b.id and h.id=p_shift and h.device_code=s.device_code
  cross join at_time a
  where c.status::text='trial' and c.amount_per_cycle=0 and c.currency='THB'
   and c.started_at<=a.stamp and c.ended_at>a.stamp
   and lower(trim(pkg.code))='custom'
   and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
   and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb)
   and c.metadata->'mobile_counter_pilot'->'enabled'='true'::jsonb
   and c.metadata->'mobile_counter_pilot'->'trial_sales_enabled'='true'::jsonb
   and jsonb_typeof(c.metadata->'mobile_counter_pilot'->'branch_ids')='array'
   and c.metadata->'mobile_counter_pilot'->'branch_ids' ? p_branch::text
   and l.lifecycle_status::text='trial' and l.data_home::text='primary' and l.desired_data_home::text='primary'
   and l.migration_status::text in ('idle','complete') and l.access_locked=false and l.lock_reason is null
   and l.payment_review_status::text='none' and l.trial_expires_at=c.ended_at
   and r.lifecycle_status::text='trial' and r.access_locked=false and r.lock_reason is null
   and r.expires_at=c.ended_at and r.expires_at>a.stamp
   and s.role::text='staff' and s.status::text='active' and s.revoked_at is null and s.expires_at>a.stamp
   and s.metadata->>'source'='mobile_counter_pilot'
   and d.status::text='active' and d.is_active and not d.is_locked and d.metadata->'mobile_counter'='true'::jsonb
   and s.shift_id is null and h.status::text='closed' and h.closed_by=p_actor and h.closed_at is not null and h.opened_by=p_actor and h.metadata->>'opened_via'='mobile_counter_pilot'
   and h.metadata->>'session_id'=p_session::text
   and (select count(*) from public.user_branch_roles br where br.tenant_id=t.id and br.branch_id=b.id and br.user_id=p_actor)=1
   and exists(select 1 from public.user_branch_roles br where br.tenant_id=t.id and br.branch_id=b.id and br.user_id=p_actor and br.role::text='staff')
   and (select count(*) from public.pos_user_device_scopes ds where ds.tenant_id=t.id and ds.branch_id=b.id and ds.user_id=p_actor)=1
   and exists(select 1 from public.pos_user_device_scopes ds where ds.tenant_id=t.id and ds.branch_id=b.id and ds.user_id=p_actor
    and ((ds.scope_mode::text='single_device' and ds.device_id=d.id) or (ds.scope_mode::text='all_devices' and ds.device_id is null)))
   and exists(select 1 from public.rw_live_branch_release x where x.tenant_id=t.id and x.branch_id=b.id and x.stage::text='readiness')
   and exists(select 1 from app.rw_mobile_shared_release_v1 x where x.tenant_id=t.id and x.branch_id=b.id)
   and exists(select 1 from public.rw_checkout_release x where x.tenant_id=t.id and x.branch_id=b.id and x.checkout_enabled and x.payment_enabled and not x.document_enabled and not x.print_enabled)
 );
$trial$;
revoke all on function app.rw_mobile_trial_closed_shift_eligible_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- REVIEW ONLY. A7 current-trial intent, reconciliation, acknowledgment and close.
-- Expired trials are deliberately denied; no post-expiry new-sale or recovery grant.
-- No role grants, release rows, common trigger changes, or activation.
-- Install the separately reviewed closed-shift helper first.

do $patch$
declare sig regprocedure;src text;acl aclitem[];ownerid oid;old_anchor text;new_anchor text;
begin
 if not exists(select 1 from pg_constraint where conrelid='public.rw_checkout_release'::regclass and conname='rw_checkout_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false')
 or exists(select 1 from public.rw_checkout_release)
 or exists(select 1 from app.rw_mobile_shared_release_v1)
 or not exists(select 1 from pg_constraint where conrelid='app.rw_mobile_shared_release_v1'::regclass and conname='rw_mobile_install_empty_fence' and convalidated and pg_get_expr(conbin,conrelid)='false')
 then raise exception 'RW_TRIAL_RECOVERY_REQUIRES_DORMANT_RELEASE';end if;
 sig:='app.rw_cash_current_scope_v1(uuid,uuid,uuid,uuid)'::regprocedure;
 select pg_get_functiondef(oid),proacl,proowner into strict src,acl,ownerid from pg_proc where oid=sig and not prosecdef;
 old_anchor:=$a$if not found or s.role not in ('owner','manager','staff') or s.device_id is null or s.shift_id is null then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;$a$;
 new_anchor:=$b$if not found or s.role not in ('owner','manager','staff') or s.device_id is null or s.shift_id is null then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 if app.rw_mobile_trial_new_sale_eligible_v1(p_tenant,p_branch,p_actor,p_session) then return s;end if;$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>1 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 execute src;
 if exists(select 1 from pg_proc where oid=sig and (proacl is distinct from acl or proowner<>ownerid or prosecdef))
 or has_function_privilege('service_role',sig,'execute') or has_function_privilege('authenticated',sig,'execute') or has_function_privilege('anon',sig,'execute') then raise exception 'RW_TRIAL_RECOVERY_ACL_DRIFT:%',sig;end if;
 sig:='public.rw_cash_register_intent_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)'::regprocedure;
 select pg_get_functiondef(oid),proacl,proowner into strict src,acl,ownerid from pg_proc where oid=sig and not prosecdef;
 old_anchor:=$a$s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);$a$;
 new_anchor:=$b$if app.rw_mobile_trial_new_sale_eligible_v1(p_tenant,p_branch,p_actor,p_session) then
  perform 1 from app.rw_mobile_shared_release_v1 where tenant_id=p_tenant and branch_id=p_branch for share;
  if not found then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 end if;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>2 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;$a$;
 new_anchor:=$b$if not app.rw_mobile_trial_new_sale_eligible_v1(p_tenant,p_branch,p_actor,p_session) and (s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp()))) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>1 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$insert into public.rw_cash_intents_v1(tenant_id$a$;
 new_anchor:=$b$if not app.rw_mobile_trial_new_sale_eligible_v1(p_tenant,p_branch,p_actor,p_session) and (s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp()))) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 insert into public.rw_cash_intents_v1(tenant_id$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>1 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 execute src;
 if exists(select 1 from pg_proc where oid=sig and (proacl is distinct from acl or proowner<>ownerid or prosecdef))
 or has_function_privilege('service_role',sig,'execute') or has_function_privilege('authenticated',sig,'execute') or has_function_privilege('anon',sig,'execute') then raise exception 'RW_TRIAL_RECOVERY_ACL_DRIFT:%',sig;end if;
 sig:='public.rw_cash_ack_paid_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,bigint,bigint)'::regprocedure;
 select pg_get_functiondef(oid),proacl,proowner into strict src,acl,ownerid from pg_proc where oid=sig and not prosecdef;
 old_anchor:=$a$s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);$a$;
 new_anchor:=$b$if app.rw_mobile_trial_new_sale_eligible_v1(p_tenant,p_branch,p_actor,p_session) then
  perform 1 from app.rw_mobile_shared_release_v1 where tenant_id=p_tenant and branch_id=p_branch for share;
  if not found then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 end if;
 s:=app.rw_cash_current_scope_v1(p_tenant,p_branch,p_actor,p_session);$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>2 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;$a$;
 new_anchor:=$b$if not app.rw_mobile_trial_new_sale_eligible_v1(p_tenant,p_branch,p_actor,p_session) and (s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=p_tenant and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp()))) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>1 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$if not found then raise exception 'RW_ACK_NOT_CONFIRMED';end if;$a$;
 new_anchor:=$b$if not found then raise exception 'RW_ACK_NOT_CONFIRMED';end if;
 if s.role='staff' and not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) and (i.session_id<>p_session or i.shift_id<>s.shift_id) then raise exception 'RW_ACK_NOT_CONFIRMED';end if;$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>1 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 execute src;
 if exists(select 1 from pg_proc where oid=sig and (proacl is distinct from acl or proowner<>ownerid or prosecdef))
 or has_function_privilege('service_role',sig,'execute') or has_function_privilege('authenticated',sig,'execute') or has_function_privilege('anon',sig,'execute') then raise exception 'RW_TRIAL_RECOVERY_ACL_DRIFT:%',sig;end if;
 sig:='app.rw_mobile_atomic_close_impl_v1(uuid,uuid,uuid,uuid,bigint)'::regprocedure;
 select pg_get_functiondef(oid),proacl,proowner into strict src,acl,ownerid from pg_proc where oid=sig and not prosecdef;
 old_anchor:=$a$s:=app.rw_cash_current_scope_v1(t,b,a,sid);$a$;
 new_anchor:=$b$if app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,sid) then
  perform 1 from app.rw_mobile_shared_release_v1 where tenant_id=t and branch_id=b for share;
  if not found then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 end if;
 s:=app.rw_cash_current_scope_v1(t,b,a,sid);$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>2 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$if s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=t and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=t and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;$a$;
 new_anchor:=$b$if not app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,sid) and (s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=t and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=t and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp()))) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>1 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$stamp:=clock_timestamp();$a$;
 new_anchor:=$b$if not app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,sid) and (s.expires_at<=clock_timestamp() or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=t and expires_at>clock_timestamp()) or not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=t and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp()))) then raise exception 'RW_RECONCILE_SCOPE_DENIED';end if;
 stamp:=clock_timestamp();$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>1 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 execute src;
 if exists(select 1 from pg_proc where oid=sig and (proacl is distinct from acl or proowner<>ownerid or prosecdef))
 or has_function_privilege('service_role',sig,'execute') or has_function_privilege('authenticated',sig,'execute') or has_function_privilege('anon',sig,'execute') then raise exception 'RW_TRIAL_RECOVERY_ACL_DRIFT:%',sig;end if;
 sig:='public.rw_cash_reconcile_atomic_v1(uuid,uuid,uuid,uuid,uuid)'::regprocedure;
 select pg_get_functiondef(oid),proacl,proowner into strict src,acl,ownerid from pg_proc where oid=sig and not prosecdef;
 old_anchor:=$a$if not found then return unknown_result;end if;$a$;
 new_anchor:=$b$if not found then return unknown_result;end if;
 if s.role='staff' and not exists(select 1 from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status='active' and (c.ended_at is null or c.ended_at>clock_timestamp())) and (i.session_id<>p_session or i.shift_id<>s.shift_id) then return unknown_result;end if;$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>1 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 execute src;
 if exists(select 1 from pg_proc where oid=sig and (proacl is distinct from acl or proowner<>ownerid or prosecdef))
 or has_function_privilege('service_role',sig,'execute') or has_function_privilege('authenticated',sig,'execute') or has_function_privilege('anon',sig,'execute') then raise exception 'RW_TRIAL_RECOVERY_ACL_DRIFT:%',sig;end if;
 sig:='public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid)'::regprocedure;
 select pg_get_functiondef(oid),proacl,proowner into strict src,acl,ownerid from pg_proc where oid=sig and not prosecdef;
 old_anchor:=$a$if not found or s.role<>'staff' or s.device_id is null$a$;
 new_anchor:=$b$if not found then raise exception 'RW_MOBILE_RECEIPT_SCOPE_DENIED';end if;
 if not ((s.shift_id=p_shift and app.rw_mobile_trial_new_sale_eligible_v1(p_tenant,p_branch,p_actor,p_session)) is true or app.rw_mobile_trial_closed_shift_eligible_v1(p_tenant,p_branch,p_actor,p_session,p_shift)) then
 if not found or s.role<>'staff' or s.device_id is null$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>1 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 old_anchor:=$a$
 then raise exception 'RW_MOBILE_RECEIPT_SCOPE_DENIED';end if;
 select * into h$a$;
 new_anchor:=$b$
 then raise exception 'RW_MOBILE_RECEIPT_SCOPE_DENIED';end if;
 end if;
 select * into h$b$;
 if (length(src)-length(replace(src,old_anchor,'')))/length(old_anchor)<>1 then raise exception 'RW_TRIAL_RECOVERY_SOURCE_DRIFT:%',sig;end if;
 src:=replace(src,old_anchor,new_anchor);
 execute src;
 if exists(select 1 from pg_proc where oid=sig and (proacl is distinct from acl or proowner<>ownerid or prosecdef))
 or has_function_privilege('service_role',sig,'execute') or has_function_privilege('authenticated',sig,'execute') or has_function_privilege('anon',sig,'execute') then raise exception 'RW_TRIAL_RECOVERY_ACL_DRIFT:%',sig;end if;
end $patch$;

-- Review-only internal evidence reader; no API access, payment acknowledgment,
-- lifecycle mutation, close or sale authorization. Retains canonical evidence tests.
create function app.rw_mobile_expired_trial_payment_evidence_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid,p_request uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,app as $status$
declare s public.pos_sessions%rowtype;i public.rw_cash_intents_v1%rowtype;q public.rw_checkout_quotes%rowtype;t public.rw_checkout_tenders%rowtype;
 unknown_result jsonb:=jsonb_build_object('status','unknown','requestId',p_request);review_result jsonb:=jsonb_build_object('status','review_required','requestId',p_request);tender jsonb;
begin
 -- Internal review only: historical session identity, not live selling authority.
 select * into s from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor and role='staff' and metadata->>'source'='mobile_counter_pilot' and device_id is not null;
 if not found then return unknown_result;end if;
 select * into i from public.rw_cash_intents_v1 where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request and actor_id=p_actor and session_id=p_session and device_id=s.device_id;
 if not found then return unknown_result;end if;
 if (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp()))<>0
 or (select count(*) from public.tenant_subscription_contracts c join public.subscription_packages pkg on pkg.id=c.package_id
 join public.tenant_data_lifecycle l on l.tenant_id=c.tenant_id join public.tenant_subscription_runtime r on r.tenant_id=c.tenant_id
 where c.tenant_id=p_tenant and c.status='trial' and c.amount_per_cycle=0 and c.currency='THB'
 and lower(trim(pkg.code))='custom' and c.started_at<=i.created_at and i.created_at<c.ended_at and c.ended_at<=clock_timestamp()
 and l.lifecycle_status='expired' and l.trial_expires_at=c.ended_at and l.data_home='primary' and l.desired_data_home='primary' and l.migration_status in ('idle','complete') and not l.access_locked and l.lock_reason is null
 and r.lifecycle_status='expired' and r.expires_at=c.ended_at and not r.access_locked and r.lock_reason is null
 and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
 and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb)
 and c.metadata->'mobile_counter_pilot'->'enabled'='true'::jsonb and c.metadata->'mobile_counter_pilot'->'trial_sales_enabled'='true'::jsonb
 and jsonb_typeof(c.metadata->'mobile_counter_pilot'->'branch_ids')='array' and c.metadata->'mobile_counter_pilot'->'branch_ids' ? p_branch::text
 )<>1
 or not exists(select 1 from public.tenants shop join public.branches b on b.tenant_id=shop.id where shop.id=p_tenant and b.id=p_branch and shop.is_active and b.is_active)
 or not exists(select 1 from public.branch_devices d where d.tenant_id=p_tenant and d.branch_id=p_branch and d.id=s.device_id and d.device_code=s.device_code and d.metadata->'mobile_counter'='true'::jsonb)
 or not exists(select 1 from public.shifts h where h.id=i.shift_id and h.tenant_id=p_tenant and h.branch_id=p_branch and h.opened_by=p_actor and h.device_code=s.device_code and h.metadata->>'opened_via'='mobile_counter_pilot' and h.metadata->>'session_id'=p_session::text)
 then return unknown_result;end if;
 -- The historical intent is independently authenticated even if no quote exists.
 if i.request_hash<>encode(sha256(convert_to(jsonb_build_array(i.tenant_id,i.branch_id,i.actor_id,i.session_id,i.device_id,i.shift_id,i.request_id,i.payload,i.expected_minor,i.received_minor,i.price_mode,i.policy_id,i.policy_revision)::text,'UTF8')),'hex') then return review_result;end if;
 if exists(select 1 from public.rw_cash_cancel_audit_v1 c where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_id=p_request) then
  if i.resolved_at is not null and exists(select 1 from public.rw_cash_cancel_audit_v1 c where c.tenant_id=p_tenant and c.branch_id=p_branch and c.request_id=p_request and c.request_hash=i.request_hash and c.actor_id=i.actor_id and c.session_id=i.session_id and c.device_id=i.device_id and c.shift_id=i.shift_id and c.created_at=i.resolved_at and c.created_at>=i.created_at and c.created_at<(select l.trial_expires_at from public.tenant_data_lifecycle l where l.tenant_id=p_tenant)) and not exists(select 1 from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request) and not exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id='rw-live:'||p_request::text) then return jsonb_build_object('status','cancelled_uncommitted','requestId',p_request,'readOnly',true,'operatorReviewRequired',true);end if;
  return review_result;
 end if;
 select * into q from public.rw_checkout_quotes where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found then
  if i.resolved_at is not null or exists(select 1 from public.orders where tenant_id=p_tenant and branch_id=p_branch and request_id='rw-live:'||p_request::text) then return review_result;end if;
  return jsonb_build_object('status','registered_unknown','requestId',p_request,'readOnly',true,'operatorReviewRequired',true);
 end if;
 -- Canonical quote uses transaction time, not the intent wall-clock time.
 -- Keep the original strict pre-expiry cutoff without comparing those clocks.
 if q.created_at>=(select l.trial_expires_at from public.tenant_data_lifecycle l where l.tenant_id=p_tenant) then return review_result;end if;
 select * into t from public.rw_checkout_tenders where tenant_id=p_tenant and branch_id=p_branch and request_id=p_request;
 if not found then return review_result;end if;
 tender:=jsonb_build_object('cashReceivedMinor',i.received_minor,'changeMinor',i.received_minor-i.expected_minor,'lines',jsonb_build_array(jsonb_build_object('method','cash','amountMinor',i.expected_minor)));
 if q.request_hash<>i.request_hash or q.actor_id<>i.actor_id or q.device_id<>i.device_id or q.session_id<>i.session_id or q.shift_id<>i.shift_id or q.payload is distinct from i.payload or q.price_mode<>i.price_mode or q.policy_id<>i.policy_id or q.policy_revision<>i.policy_revision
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
 return jsonb_build_object('status','snapshot_paid','readOnly',true,'operatorReviewRequired',true,'requestId',p_request,'orderId',q.order_id,'paidMinor',i.expected_minor,'receivedMinor',i.received_minor,'changeMinor',t.change_minor);
end $status$;

revoke all on function app.rw_mobile_expired_trial_payment_evidence_v1(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

commit;
