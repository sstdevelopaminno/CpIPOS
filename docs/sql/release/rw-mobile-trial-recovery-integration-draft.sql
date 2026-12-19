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
