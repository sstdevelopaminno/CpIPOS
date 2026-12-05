-- Architecture rehearsal, not an installable production migration.
-- No writer, activation RPC, grant changes to shared tables, or new enrolment.
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
create function public.rw_checkout_readiness_candidate(p_tenant uuid,p_branch uuid,p_actor uuid,p_session uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $gate$
declare s public.pos_sessions%rowtype; enrolled boolean; device_allowed boolean;
begin
 if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;
 perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
 select * into s from public.pos_sessions where id=p_session and tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor
 and status='active' and revoked_at is null and expires_at>statement_timestamp();
 if not found or s.role not in ('owner','manager') or not exists(select 1 from public.user_branch_roles r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.user_id=p_actor and r.role::text=s.role)
 then raise exception 'RW_SESSION_INVALID';end if;
 -- Deliberately require explicit device scope for the initial pilot. Missing or
 -- ambiguous scope is not treated as permission, even for an owner.
 if s.device_id is null or coalesce(btrim(s.device_code),'')='' or not exists(
 select 1 from public.branch_devices d where d.id=s.device_id and d.tenant_id=p_tenant and d.branch_id=p_branch and d.device_code=s.device_code and d.status='active' and d.is_active and not d.is_locked)
 then raise exception 'RW_DEVICE_INVALID';end if;
 select count(*)=1 and coalesce(bool_and((scope_mode='all_devices' and device_id is null) or (scope_mode='single_device' and device_id=s.device_id)),false)
 into device_allowed from public.pos_user_device_scopes where tenant_id=p_tenant and branch_id=p_branch and user_id=p_actor;
 if device_allowed is distinct from true then raise exception 'RW_DEVICE_SCOPE_DENIED';end if;
 if s.shift_id is null or not exists(select 1 from public.shifts sh where sh.id=s.shift_id and sh.tenant_id=p_tenant and sh.branch_id=p_branch and sh.status='open' and sh.device_code=s.device_code)
 then raise exception 'RW_SHIFT_INVALID';end if;
 -- Strict initial pilot: runtime row required, no grace/demo or provisional fallback.
 if not exists(select 1 from public.tenant_subscription_runtime rt where rt.tenant_id=p_tenant and not rt.access_locked
 and rt.expires_at>statement_timestamp() and rt.lock_reason is null)
 then raise exception 'RW_SUBSCRIPTION_RUNTIME_DENIED';end if;
 select exists(select 1 from public.rw_live_branch_release r where r.tenant_id=p_tenant and r.branch_id=p_branch and r.stage='readiness') into enrolled;
 return jsonb_build_object('version',1,'eligible',true,'session_verified',true,'device_verified',true,'shift_verified',true,'readiness_enrolled',enrolled,
 'checkout_write_enabled',false,'payment_write_enabled',false,'document_write_enabled',false,'print_enqueue_enabled',false,'production_release_authorized',false);
end $gate$;
revoke all on function public.rw_checkout_readiness_candidate(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rw_checkout_readiness_candidate(uuid,uuid,uuid,uuid) to service_role;
