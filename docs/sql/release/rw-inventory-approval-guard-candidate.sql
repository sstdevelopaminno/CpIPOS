-- Candidate: retain original owner/manager and staff cancel-bill branches verbatim.
-- The permit is transaction-local, exact-target and checked against a live inventory session.
create or replace function app.enforce_approval_approver_role() returns trigger language plpgsql set search_path=pg_catalog,public,app,extensions as $approval_guard$
declare permit jsonb; scope jsonb;
begin
  if exists (
    select 1
    from user_branch_roles ubr
    where ubr.user_id = new.approved_by
      and ubr.tenant_id = new.tenant_id
      and ubr.branch_id = new.branch_id
      and ubr.role in ('manager', 'owner')
  ) then
    return new;
  end if;

  if new.action = 'cancel_bill' and exists (
    select 1
    from user_branch_roles ubr
    join pos_user_approval_permissions permission
      on permission.tenant_id = ubr.tenant_id
     and permission.branch_id = ubr.branch_id
     and permission.user_id = ubr.user_id
     and permission.action = 'cancel_bill'
     and permission.is_enabled = true
    where ubr.user_id = new.approved_by
      and ubr.tenant_id = new.tenant_id
      and ubr.branch_id = new.branch_id
      and ubr.role = 'staff'
  ) then
    return new;
  end if;

  -- The legacy manager PIN table also serves as the exact movement binding.
  -- A warehouse count is role/PIN-session authorized, NOT manager-approved.
  -- Only the service-role atomic writer sets this transaction-local permit;
  -- never accept a generic warehouse approver or a permit on another action.
  if current_user='service_role' and new.action='stock_adjustment'
     and new.target_table='stock_movements' and new.requested_by=new.approved_by
     and nullif(current_setting('rw.inventory_count_authorization_v1',true),'') is not null then
    permit:=current_setting('rw.inventory_count_authorization_v1',true)::jsonb;
    if permit->>'approvalId'=new.id::text and permit->>'movementId'=new.target_id::text
       and permit->>'tenantId'=new.tenant_id::text and permit->>'branchId'=new.branch_id::text
       and permit->>'actorId'=new.approved_by::text
       and permit->>'note'=new.note and permit->>'expiresAt'=new.expires_at::text
       and new.expires_at>clock_timestamp() then
      scope:=public.rw_inventory_session_scope_v1(new.branch_id,permit->>'sessionHash');
      if scope->>'role'='warehouse_staff' and scope->>'tenantId'=new.tenant_id::text
         and scope->>'userId'=new.approved_by::text then
        if tg_op='INSERT' and new.consumed_at is null then return new;end if;
        if tg_op='UPDATE' and old.consumed_at is null and new.consumed_at is not null
           and (to_jsonb(old)-'consumed_at')=(to_jsonb(new)-'consumed_at') then return new;end if;
      end if;
    end if;
  end if;

  raise exception 'Approver is not authorized for this action in the same branch.';
end;
$approval_guard$;
