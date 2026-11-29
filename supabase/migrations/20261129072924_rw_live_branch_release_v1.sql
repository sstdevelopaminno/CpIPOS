-- Additive migration candidate, NOT yet installed. Does not alter existing
-- tables, triggers, payment RPCs, subscriptions or customer records.
begin;
set local lock_timeout='3s';
create table public.rw_live_branch_release (
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 stage text not null default 'disabled' check(stage in ('disabled','readiness')),
 approved_by uuid not null references public.users_profiles(id),
 approval_ref text not null check(length(btrim(approval_ref)) between 12 and 120),
 created_at timestamptz not null default now(),
 primary key(tenant_id,branch_id)
);
alter table public.rw_live_branch_release enable row level security;
revoke all on public.rw_live_branch_release from public,anon,authenticated,service_role;
grant select on public.rw_live_branch_release to service_role;
-- No service writer or customer enrolment RPC. Only an independently reviewed
-- administrative change may enrol a branch. No write-enabled stage exists.
create function public.rw_require_live_actor_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_owner boolean)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
 if not exists(select 1 from public.tenants t join public.branches b on b.tenant_id=t.id
 join public.user_branch_roles r on r.tenant_id=t.id and r.branch_id=b.id
 join public.users_profiles u on u.id=r.user_id
 where t.id=p_tenant and t.is_active and b.id=p_branch and b.is_active and u.id=p_actor and u.is_active
 and (r.role='owner' or (not p_owner and r.role='manager'))) then raise exception 'FORBIDDEN_PROCUREMENT'; end if;
 if (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=p_tenant
 and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now()))<>1
 or not exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages p on p.id=c.package_id
 where c.tenant_id=p_tenant and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>now())
 and lower(trim(p.code))='custom' and c.currency='THB' and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
 and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k
 where c.metadata->'sales_modes'->k='true'::jsonb)) then raise exception 'RW_THB_REQUIRED'; end if;
end $$;


create function public.rw_live_readiness_v1(p_tenant uuid,p_branch uuid,p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $gate$
declare enrolled boolean;
begin
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 select exists(select 1 from public.rw_live_branch_release r
 join public.branches b on b.id=r.branch_id and b.tenant_id=r.tenant_id and b.is_active
 where r.tenant_id=p_tenant and r.branch_id=p_branch and r.stage='readiness') into enrolled;
 return jsonb_build_object('eligible',true,'readiness_enrolled',enrolled,'warehouse_write_enabled',false,'checkout_write_enabled',false,'finance_write_enabled',false,'production_release_authorized',false);
end $gate$;
revoke all on function public.rw_require_live_actor_v1(uuid,uuid,uuid,boolean),public.rw_live_readiness_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_require_live_actor_v1(uuid,uuid,uuid,boolean),public.rw_live_readiness_v1(uuid,uuid,uuid) to service_role;
commit;
