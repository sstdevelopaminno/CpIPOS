set local lock_timeout='3s';
set local statement_timeout='30s';
lock table public.rw_live_branch_release in share row exclusive mode;
do $dormant$begin if exists(select 1 from public.rw_live_branch_release) then raise exception 'RW_DORMANT_INSTALL_REQUIRES_EMPTY_REGISTRY';end if;end$dormant$;
-- Candidate only. Install after exact CI and migration review.
-- Independent fixed-window limiter for RW PIN verification; no shared login changes.
create table public.rw_branch_stock_pin_limits (
 tenant_id uuid not null,
 branch_id uuid not null,
 window_started_at timestamptz not null,
 attempts integer not null check(attempts between 1 and 11),
 primary key(tenant_id,branch_id),
 foreign key(tenant_id,branch_id) references public.rw_live_branch_release(tenant_id,branch_id) on delete cascade
);
alter table public.rw_branch_stock_pin_limits enable row level security;
revoke all on public.rw_branch_stock_pin_limits from public,anon,authenticated,service_role;
grant select,insert,update on public.rw_branch_stock_pin_limits to service_role;
create function public.rw_branch_stock_pin_limit_v1(p_tenant uuid,p_branch uuid,p_actor uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $limit$
declare v_now timestamptz:=clock_timestamp(); v_started timestamptz; v_attempts integer;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled) then
  raise exception 'RW_BRANCH_STOCK_NOT_ENABLED';
 end if;
 insert into public.rw_branch_stock_pin_limits as l(tenant_id,branch_id,window_started_at,attempts)
 values(p_tenant,p_branch,v_now,1)
 on conflict(tenant_id,branch_id) do update set
  attempts=case when l.window_started_at+interval '60 seconds'<=v_now then 1 else least(l.attempts+1,11) end,
  window_started_at=case when l.window_started_at+interval '60 seconds'<=v_now then v_now else l.window_started_at end
 returning window_started_at,attempts into v_started,v_attempts;
 return jsonb_build_object('ok',v_attempts<=10,'retry_after_seconds',case when v_attempts<=10 then 0 else greatest(1,ceil(extract(epoch from v_started+interval '60 seconds'-clock_timestamp()))::integer) end);
end $limit$;
revoke all on function public.rw_branch_stock_pin_limit_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_branch_stock_pin_limit_v1(uuid,uuid,uuid) to service_role;
