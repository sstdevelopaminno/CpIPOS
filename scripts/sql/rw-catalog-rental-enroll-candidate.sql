-- Manual IT enrollment template. Run only through an authorized administrative
-- connection, with verified IT approver ID and recorded approval reference.
-- This is NOT a migration, public RPC or auto-enrollment job.
-- Usage: psql -v tenant_id=... -v branch_id=... -v approver_id=... -v approval_ref=... -f <file>
\set ON_ERROR_STOP on
begin;
set local lock_timeout='3s';
select set_config('rw.enroll_tenant', :'tenant_id', true),
       set_config('rw.enroll_branch', :'branch_id', true),
       set_config('rw.enroll_approver', :'approver_id', true),
       set_config('rw.enroll_reference', :'approval_ref', true);
do $enroll$
declare
 t uuid:=current_setting('rw.enroll_tenant')::uuid;
 b uuid:=current_setting('rw.enroll_branch')::uuid;
 a uuid:=current_setting('rw.enroll_approver')::uuid;
 ref text:=btrim(current_setting('rw.enroll_reference'));
 owner_id uuid;
begin
 if length(ref) not between 12 and 120 then raise exception 'RW_APPROVAL_REFERENCE_REQUIRED';end if;
 if not exists(select 1 from public.users_profiles where id=a and is_active and archived_at is null and platform_role='it_support') then raise exception 'RW_IT_APPROVER_REQUIRED';end if;
 -- Serialize against concurrent runs for this branch; do not overwrite an
 -- existing approval or change any warehouse transaction flags.
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog_enroll:'||t::text||':'||b::text,0));
 if exists(select 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b) then raise exception 'RW_EXISTING_RELEASE_REVIEW_REQUIRED';end if;
 if not exists(select 1 from public.tenant_data_lifecycle where tenant_id=t and access_locked=false and lifecycle_status in ('trial','active')) then raise exception 'RW_LIFECYCLE_NOT_ELIGIBLE';end if;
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
end $enroll$;
-- Verify intended single row before COMMIT; no stock or accounting writes.
select stage,catalog_enabled,master_data_enabled,purchasing_enabled,goods_receipt_enabled,transfer_draft_enabled from public.rw_live_branch_release where tenant_id=current_setting('rw.enroll_tenant')::uuid and branch_id=current_setting('rw.enroll_branch')::uuid;
commit;
