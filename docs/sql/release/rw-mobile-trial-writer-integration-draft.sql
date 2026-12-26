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
