-- CANDIDATE: IT approval only. No activation until reviewed and deployed.
-- Dedicated non-exposed schema. Definer required to preserve release table read-only
-- service grants; the public wrapper is INVOKER and callable by service_role only.
create schema rw_it_private;
revoke all on schema rw_it_private from public,anon,authenticated,service_role;
grant usage on schema rw_it_private to service_role;
create function rw_it_private.approve_catalog(t uuid,b uuid,a uuid,ref text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $enroll$
declare
 owner_id uuid;
 actor_role text;
begin
 if t is null or b is null or a is null or ref is null or length(ref) not between 12 and 120 then raise exception 'RW_APPROVAL_REFERENCE_REQUIRED';end if;
 select platform_role::text into actor_role from public.users_profiles where id=a and is_active and archived_at is null and platform_role in ('it_admin','it_support');
 if actor_role is null then raise exception 'RW_IT_APPROVER_REQUIRED';end if;
 -- Serialize against concurrent runs for this branch; do not overwrite an
 -- existing approval or change any warehouse transaction flags.
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||t::text||':'||b::text,0));
 if exists(select 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b) then raise exception 'RW_EXISTING_RELEASE_REVIEW_REQUIRED';end if;
 if not exists(select 1 from public.tenant_data_lifecycle where tenant_id=t and access_locked=false and lifecycle_status in ('trial','active'))
 or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=t and access_locked=false and lifecycle_status in ('trial','active') and (expires_at is null or expires_at>now()) and lock_reason is distinct from 'subscription_payment_provisional_review') then raise exception 'RW_LIFECYCLE_NOT_ELIGIBLE';end if;
 select u.id into owner_id from public.user_branch_roles r join public.users_profiles u on u.id=r.user_id where r.tenant_id=t and r.branch_id=b and r.role='owner' and u.is_active and u.archived_at is null order by u.id limit 1;
 if owner_id is null then raise exception 'RW_OWNER_REQUIRED';end if;
 perform public.rw_require_live_actor_v1(t,b,owner_id,true);
 -- Existing products and opening stock require separate reconciliation.
 if exists(select 1 from public.products where tenant_id=t and branch_id=b)
 or exists(select 1 from public.ingredients where tenant_id=t and branch_id=b)
 or exists(select 1 from public.stock_movements where tenant_id=t and branch_id=b)
 or exists(select 1 from public.orders where tenant_id=t and branch_id=b)
 or exists(select 1 from public.rw_warehouse_ledger where tenant_id=t) then raise exception 'RW_EXISTING_DATA_REVIEW_REQUIRED';end if;
 insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref,catalog_enabled,master_data_enabled,purchasing_enabled,goods_receipt_enabled,transfer_draft_enabled)
 values(t,b,'readiness',a,ref,true,false,false,false,false);
 insert into public.audit_logs(tenant_id,branch_id,actor_user_id,actor_role,action,target_table,target_id,metadata,user_id,role,module,entity_type,entity_id,after_data)
 values(t,b,a,actor_role,'rw_catalog_rental_approved','rw_live_branch_release',b,jsonb_build_object('approval_ref',ref),a,actor_role,'it_admin','rw_live_branch_release',b::text,jsonb_build_object('catalog_enabled',true,'stage','readiness'));
 return jsonb_build_object('tenant_id',t,'branch_id',b,'catalog_enabled',true,'stage','readiness');
end $enroll$;
revoke all on function rw_it_private.approve_catalog(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function rw_it_private.approve_catalog(uuid,uuid,uuid,text) to service_role;
create function public.rw_it_approve_catalog_v1(p_tenant uuid,p_branch uuid,p_actor uuid,p_approval_ref text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $rpc$
begin
 if current_user <> 'service_role' then raise exception 'RW_IT_APPROVER_REQUIRED';end if;
 return rw_it_private.approve_catalog(p_tenant,p_branch,p_actor,btrim(p_approval_ref));
end $rpc$;
revoke all on function public.rw_it_approve_catalog_v1(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.rw_it_approve_catalog_v1(uuid,uuid,uuid,text) to service_role;
