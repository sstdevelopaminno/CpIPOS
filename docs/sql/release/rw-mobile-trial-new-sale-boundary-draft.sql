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
