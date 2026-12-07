begin;
set local lock_timeout='3s';
-- Candidate only: do not register or install until POS role ingress is fenced.
-- No new enum, role grant, POS session, approval, stock or finance write.
create table public.rw_inventory_sessions_v1(
 token_hash text primary key check(token_hash ~ '^[0-9a-f]{64}$'),
 tenant_id uuid not null references public.tenants(id),
 branch_id uuid not null references public.branches(id),
 user_id uuid not null references public.users_profiles(id),
 role_at_login text not null check(role_at_login in ('owner','manager','warehouse_staff')),
 credential_fingerprint text not null check(credential_fingerprint ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 revoked_at timestamptz,
 check(expires_at>created_at and expires_at<=created_at+interval '31 minutes')
);
create index rw_inventory_sessions_v1_actor_idx on public.rw_inventory_sessions_v1(tenant_id,branch_id,user_id,expires_at);
create index rw_inventory_sessions_v1_expiry_idx on public.rw_inventory_sessions_v1(expires_at);
create table public.rw_inventory_login_limits_v1(
 branch_id uuid not null references public.branches(id),
 key_hash text not null check(key_hash='branch' or key_hash ~ '^[0-9a-f]{64}$'),
 window_no bigint not null, attempts integer not null check(attempts between 1 and 101),
 primary key(branch_id,key_hash)
);
alter table public.rw_inventory_sessions_v1 enable row level security;
alter table public.rw_inventory_login_limits_v1 enable row level security;
revoke all on public.rw_inventory_sessions_v1,public.rw_inventory_login_limits_v1 from public,anon,authenticated,service_role;
grant select,insert,delete on public.rw_inventory_sessions_v1 to service_role;
grant update(revoked_at) on public.rw_inventory_sessions_v1 to service_role;
grant select,insert,update,delete on public.rw_inventory_login_limits_v1 to service_role;

-- Exact branch, current active identity, current package and dedicated release scope.
-- Compare role as text so the candidate can be rehearsed before an enum migration.
create function public.rw_inventory_actor_v1(b uuid,a uuid)
returns table(tenant_id uuid,role_name text,pin_hash text,employee_code text)
language sql security invoker set search_path=pg_catalog,public as $actor$
 select t.id,r.role::text,u.pin_hash,p.employee_code
 from public.branches br
 join public.tenants t on t.id=br.tenant_id and t.is_active
 join public.user_branch_roles r on r.tenant_id=t.id and r.branch_id=br.id and r.user_id=a
 join public.users_profiles u on u.id=r.user_id and u.is_active and u.archived_at is null and u.platform_role::text='tenant_user'
 join public.pos_user_profiles p on p.tenant_id=t.id and p.user_id=u.id
 join public.tenant_data_lifecycle l on l.tenant_id=t.id
 join public.tenant_subscription_runtime s on s.tenant_id=t.id
 join public.rw_live_branch_release g on g.tenant_id=t.id and g.branch_id=br.id
 where current_user='service_role' and br.id=b and br.is_active
 and r.role::text in ('owner','manager','warehouse_staff')
 and u.pin_hash is not null
 and g.stage='readiness' and g.catalog_enabled and g.branch_stock_adjustment_enabled
 and l.lifecycle_status='active' and l.data_home='primary' and l.desired_data_home='primary' and l.migration_status='idle' and not l.access_locked
 and s.lifecycle_status='active' and not s.access_locked and s.expires_at>clock_timestamp()
 and exists(select 1 from public.pos_user_device_scopes d where d.tenant_id=t.id and d.branch_id=br.id and d.user_id=a and d.scope_mode='all_devices' and d.device_id is null)
 and not exists(select 1 from public.pos_user_device_scopes d where d.tenant_id=t.id and d.branch_id=br.id and d.user_id=a and (d.scope_mode<>'all_devices' or d.device_id is not null))
 and (select count(*) from public.tenant_subscription_contracts c where c.tenant_id=t.id and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp()))=1
 and exists(select 1 from public.tenant_subscription_contracts c join public.subscription_packages sp on sp.id=c.package_id
 where c.tenant_id=t.id and c.status in ('active','trial') and (c.ended_at is null or c.ended_at>clock_timestamp())
 and lower(trim(sp.code))='custom' and c.currency='THB' and c.metadata->'sales_modes'->'retail_wholesale'='true'::jsonb
 and not exists(select 1 from unnest(array['takeaway','home','dine_in','buffet_table','delivery','optical_retail','recycling']) k where c.metadata->'sales_modes'->k='true'::jsonb));
$actor$;

-- Rate limit before returning a credential to the trusted server. A denied
-- attempt returns NULL rather than raising, so the counter commits.
create function public.rw_inventory_login_admit_v1(b uuid,code text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $admit$
declare w bigint:=floor(extract(epoch from clock_timestamp())/300)::bigint; n integer; k text; v record; uid uuid;
begin
 if current_user<>'service_role' or b is null or code is null or code !~ '^[0-9]{1,32}$' then return null;end if;
 if not exists(select 1 from public.branches where id=b and is_active) then return null;end if;
 insert into public.rw_inventory_login_limits_v1(branch_id,key_hash,window_no,attempts) values(b,'branch',w,1)
 on conflict(branch_id,key_hash) do update set window_no=excluded.window_no,attempts=case when rw_inventory_login_limits_v1.window_no=excluded.window_no then least(rw_inventory_login_limits_v1.attempts+1,101) else 1 end returning attempts into n;
 if n>100 then return null;end if;
 k:=encode(sha256(convert_to(code,'UTF8')),'hex');
 insert into public.rw_inventory_login_limits_v1(branch_id,key_hash,window_no,attempts) values(b,k,w,1)
 on conflict(branch_id,key_hash) do update set window_no=excluded.window_no,attempts=case when rw_inventory_login_limits_v1.window_no=excluded.window_no then least(rw_inventory_login_limits_v1.attempts+1,101) else 1 end returning attempts into n;
 if n>5 then return null;end if;
 -- Bounded cleanup, performed only within the already locked branch.
 delete from public.rw_inventory_login_limits_v1 where (branch_id,key_hash) in
 (select branch_id,key_hash from public.rw_inventory_login_limits_v1 where branch_id=b and window_no<w-12 order by window_no limit 100);
 if (select count(*) from public.pos_user_profiles p join public.branches br on br.tenant_id=p.tenant_id where br.id=b and p.employee_code=code)<>1 then return null;end if;
 select p.user_id into uid from public.pos_user_profiles p join public.branches br on br.tenant_id=p.tenant_id where br.id=b and p.employee_code=code;
 if not found then return null;end if;
 select * into v from public.rw_inventory_actor_v1(b,uid);
 if not found or v.employee_code<>code then return null;end if;
 return jsonb_build_object('userId',uid,'tenantId',v.tenant_id,'role',v.role_name,'pinHash',v.pin_hash);
end $admit$;

-- Called only after server bcrypt verification. Recheck current credential,
-- membership, role, branch and entitlement; never create a general POS session.
create function public.rw_inventory_session_issue_v1(b uuid,a uuid,h text,observed_fingerprint text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $issue$
declare v record; expiry timestamptz:=clock_timestamp()+interval '30 minutes';
begin
 if current_user<>'service_role' or h is null or h !~ '^[0-9a-f]{64}$' or observed_fingerprint is null then return null;end if;
 select * into v from public.rw_inventory_actor_v1(b,a);
 if not found or encode(sha256(convert_to(v.pin_hash,'UTF8')),'hex') is distinct from observed_fingerprint then return null;end if;
 delete from public.rw_inventory_sessions_v1 where token_hash in
 (select token_hash from public.rw_inventory_sessions_v1 where tenant_id=v.tenant_id and branch_id=b and user_id=a and expires_at<=clock_timestamp() order by expires_at limit 100);
 insert into public.rw_inventory_sessions_v1(token_hash,tenant_id,branch_id,user_id,role_at_login,credential_fingerprint,expires_at)
 values(h,v.tenant_id,b,a,v.role_name,observed_fingerprint,expiry);
 return jsonb_build_object('branchId',b,'expiresAt',expiry);
end $issue$;

create function public.rw_inventory_session_scope_v1(b uuid,h text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $scope$
declare v public.rw_inventory_sessions_v1%rowtype; actor record;
begin
 if current_user<>'service_role' or h is null or h !~ '^[0-9a-f]{64}$' then return null;end if;
 select * into v from public.rw_inventory_sessions_v1 where token_hash=h and branch_id=b and revoked_at is null and expires_at>clock_timestamp();
 if not found then return null;end if;
 select * into actor from public.rw_inventory_actor_v1(b,v.user_id);
 if not found or actor.tenant_id<>v.tenant_id or actor.role_name<>v.role_at_login or encode(sha256(convert_to(actor.pin_hash,'UTF8')),'hex')<>v.credential_fingerprint then return null;end if;
 return jsonb_build_object('tenantId',v.tenant_id,'branchId',b,'userId',v.user_id,'role',v.role_at_login,'expiresAt',v.expires_at);
end $scope$;
revoke all on function public.rw_inventory_actor_v1(uuid,uuid),public.rw_inventory_login_admit_v1(uuid,text),public.rw_inventory_session_issue_v1(uuid,uuid,text,text),public.rw_inventory_session_scope_v1(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_actor_v1(uuid,uuid),public.rw_inventory_login_admit_v1(uuid,text),public.rw_inventory_session_issue_v1(uuid,uuid,text,text),public.rw_inventory_session_scope_v1(uuid,text) to service_role;

-- Exact lookup only, no price/cost disclosure or full catalogue downloads.
create function public.rw_inventory_lookup_v1(b uuid,h text,sku text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $lookup$
declare scope jsonb; t uuid; p public.products%rowtype; i public.ingredients%rowtype; verified boolean:=false;
begin
 scope:=public.rw_inventory_session_scope_v1(b,h);
 if scope is null or sku is null or length(sku) not between 1 and 128 then return null;end if;
 t:=(scope->>'tenantId')::uuid;
 if (select count(*) from public.products x where x.tenant_id=t and x.branch_id=b and x.sku=rw_inventory_lookup_v1.sku and x.is_active and x.deleted_at is null)<>1 then return jsonb_build_object('found',false);end if;
 select * into p from public.products x where x.tenant_id=t and x.branch_id=b and x.sku=rw_inventory_lookup_v1.sku and x.is_active and x.deleted_at is null;
 if p.stock_deduction_mode='recipe_deduction' and (select count(*) from public.recipes r where r.product_id=p.id)=1 then
  select ing.* into i from public.recipes r join public.ingredients ing on ing.id=r.ingredient_id
  where r.product_id=p.id and r.tenant_id=t and r.branch_id=b and ing.tenant_id=t and ing.branch_id=b and ing.base_unit='piece' and ing.name like 'STOCK:%' and r.quantity_per_item=1 and not r.applies_when_takeaway_only;
  if found and (select count(*) from public.recipes r where r.ingredient_id=i.id)=1 and i.quantity_on_hand between 0 and 999999999 and i.quantity_on_hand=trunc(i.quantity_on_hand) then verified:=true;end if;
 end if;
 return jsonb_build_object('found',true,'productId',p.id,'sku',p.sku,'name',p.name,'category',p.category,'version',p.updated_at,'quantity',case when verified then i.quantity_on_hand else null end,
 'canAdjust',verified and coalesce(i.avg_unit_cost>0,false) and scope->>'role' in ('owner','manager','warehouse_staff'));
end $lookup$;
revoke all on function public.rw_inventory_lookup_v1(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_lookup_v1(uuid,text,text) to service_role;

-- Candidate only. Shared RLS helpers: preserve existing branches for all other
-- roles, but never treat an inventory-only membership as general Auth access.
-- Existing explicit role checks must also reject warehouse_staff.
create or replace function app.has_branch_access(p_tenant_id uuid,p_branch_id uuid)
returns boolean language sql stable security definer set search_path=public as $f$
 select app.is_it_admin() or exists (
  select 1 from public.user_branch_roles ubr join public.users_profiles up on up.id=ubr.user_id
  where ubr.user_id=auth.uid() and ubr.tenant_id=p_tenant_id and ubr.branch_id=p_branch_id
   and up.is_active=true and ubr.role::text<>'warehouse_staff'
 );
$f$;
create or replace function app.has_tenant_access(p_tenant_id uuid)
returns boolean language sql stable security definer set search_path=public as $f$
 select app.is_it_admin() or exists (
  select 1 from public.user_branch_roles ubr join public.users_profiles up on up.id=ubr.user_id and up.is_active=true
  where ubr.user_id=auth.uid() and ubr.tenant_id=p_tenant_id and ubr.role::text<>'warehouse_staff'
 );
$f$;
create or replace function app.has_role(p_tenant_id uuid,p_branch_id uuid,allowed_roles public.branch_role[])
returns boolean language sql stable security definer set search_path=public as $f$
 select exists (
  select 1 from public.user_branch_roles ubr join public.users_profiles up on up.id=ubr.user_id and up.is_active=true
  where ubr.user_id=auth.uid() and ubr.tenant_id=p_tenant_id and ubr.branch_id=p_branch_id
   and ubr.role=any(allowed_roles) and ubr.role::text<>'warehouse_staff'
 );
$f$;

-- Candidate only, after the separate enum commit and inventory session candidate.
-- Warehouse staff is a dedicated identity, not a sales role or an existing account conversion.
create function public.rw_warehouse_staff_membership_fence_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $fence$
begin
 perform pg_advisory_xact_lock(hashtextextended('rw-inventory-user:'||new.user_id::text,0));
 if tg_op='UPDATE' and (old.role::text='warehouse_staff' or new.role::text='warehouse_staff') and
 (old.role is distinct from new.role or old.user_id is distinct from new.user_id or old.tenant_id is distinct from new.tenant_id or old.branch_id is distinct from new.branch_id) then
  raise exception 'RW_WAREHOUSE_SEPARATE_IDENTITY';
 end if;
 if new.role::text='warehouse_staff' then
  if current_setting('role',true) in ('anon','authenticated') then raise exception 'RW_INVENTORY_PROVISION_SERVICE_ONLY';end if;
  if exists(select 1 from public.user_branch_roles r where r.user_id=new.user_id and (r.role::text<>'warehouse_staff' or r.tenant_id<>new.tenant_id)) or
     exists(select 1 from public.pos_sessions s where s.user_id=new.user_id and s.status::text='active') then raise exception 'RW_WAREHOUSE_SEPARATE_IDENTITY';end if;
 else
  if exists(select 1 from public.user_branch_roles r where r.user_id=new.user_id and r.role::text='warehouse_staff') then raise exception 'RW_WAREHOUSE_SEPARATE_IDENTITY';end if;
 end if;
 return new;
end $fence$;
create trigger trg_rw_warehouse_staff_membership_fence before insert or update of user_id,tenant_id,branch_id,role on public.user_branch_roles for each row execute function public.rw_warehouse_staff_membership_fence_v1();
create function public.rw_warehouse_staff_pos_session_fence_v1()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $fence$
begin
 if new.status::text<>'active' then return new;end if;
 perform pg_advisory_xact_lock(hashtextextended('rw-inventory-user:'||new.user_id::text,0));
 if new.role::text='warehouse_staff' or exists(select 1 from public.user_branch_roles r where r.user_id=new.user_id and r.role::text='warehouse_staff') then raise exception 'RW_INVENTORY_ONLY';end if;
 return new;
end $fence$;
create trigger trg_rw_warehouse_staff_pos_session_fence before insert or update of user_id,role,status on public.pos_sessions for each row execute function public.rw_warehouse_staff_pos_session_fence_v1();
revoke all on function public.rw_warehouse_staff_membership_fence_v1(),public.rw_warehouse_staff_pos_session_fence_v1() from public,anon,authenticated,service_role;

create function public.rw_warehouse_staff_provision_ready_v1(t uuid,b uuid,a uuid)
returns boolean language plpgsql security invoker set search_path=pg_catalog,public as $ready$
begin
 if current_user<>'service_role' then return false;end if;
 if not exists(select 1 from pg_enum where enumtypid='public.branch_role'::regtype and enumlabel='warehouse_staff') or
 (select count(*) from pg_trigger where not tgisinternal and tgenabled='O' and ((tgrelid='public.user_branch_roles'::regclass and tgname='trg_rw_warehouse_staff_membership_fence') or (tgrelid='public.pos_sessions'::regclass and tgname='trg_rw_warehouse_staff_pos_session_fence')))<>2 then return false;end if;
 if position('warehouse_staff' in pg_get_functiondef(to_regprocedure('app.has_branch_access(uuid,uuid)'))) = 0 or to_regprocedure('app.has_branch_access(uuid,uuid)') is null or position('warehouse_staff' in pg_get_functiondef(to_regprocedure('app.has_tenant_access(uuid)'))) = 0 or to_regprocedure('app.has_tenant_access(uuid)') is null or position('warehouse_staff' in pg_get_functiondef(to_regprocedure('app.has_role(uuid,uuid,public.branch_role[])'))) = 0 or to_regprocedure('app.has_role(uuid,uuid,public.branch_role[])') is null then return false;end if;
 perform public.rw_require_live_actor_v1(t,b,a,true);
 return exists(select 1 from public.rw_inventory_actor_v1(b,a) x where x.tenant_id=t and x.role_name='owner');
end $ready$;
revoke all on function public.rw_warehouse_staff_provision_ready_v1(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rw_warehouse_staff_provision_ready_v1(uuid,uuid,uuid) to service_role;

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

-- Lock authorization rows without granting UPDATE on the read-only release table.
-- Service-role callers only; the definer does not return data or write rows.
create function public.rw_inventory_lock_scope_v1(t uuid,b uuid,a uuid,h text)
returns void language plpgsql security definer set search_path=pg_catalog,public as $lock$
begin
  perform 1 from public.rw_inventory_sessions_v1 where token_hash=h and tenant_id=t and branch_id=b and user_id=a for share;
  if not found then raise exception 'RW_FORBIDDEN';end if;
  perform 1 from public.tenants where id=t for share;
  perform 1 from public.branches where id=b and tenant_id=t for share;
  perform 1 from public.user_branch_roles where tenant_id=t and branch_id=b and user_id=a for share;
  perform 1 from public.users_profiles where id=a for share;
  perform 1 from public.pos_user_profiles where tenant_id=t and user_id=a for share;
  perform 1 from public.pos_user_device_scopes where tenant_id=t and branch_id=b and user_id=a for share;
  perform 1 from public.tenant_data_lifecycle where tenant_id=t for share;
  perform 1 from public.tenant_subscription_runtime where tenant_id=t for share;
  perform 1 from public.rw_live_branch_release where tenant_id=t and branch_id=b for share;
  perform 1 from public.tenant_subscription_contracts where tenant_id=t and status in ('active','trial') for share;
end $lock$;
revoke all on function public.rw_inventory_lock_scope_v1(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_lock_scope_v1(uuid,uuid,uuid,text) to service_role;

-- Candidate: install only after review of live canonical source and session/role candidates.
-- Preserve the original owner/manager writer signature and transaction body.
-- Both entry points execute one canonical core. The inventory branch allows
-- count correction only with live, branch-bound role authority. The historical
-- manager_pin_approvals row is an exact movement authorization record, NOT a
-- claim that a separate manager PIN was entered; note explicitly records the role/session.
create function public.rw_inventory_stock_core_v2(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_kind text,p_delta integer,p_opening_unit_cost numeric,p_reason text,p_evidence text,p_session_hash text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $rw$
declare
 v_ingredient public.ingredients%rowtype;
 v_prior public.rw_warehouse_commands%rowtype;
 v_movement_id uuid:=gen_random_uuid();
 v_approval_id uuid:=gen_random_uuid();
 v_request text:='rw-live-adjust:'||p_request::text;
 v_command jsonb;
 v_result jsonb;
 v_next_qty numeric;
 v_next_cost numeric;
 v_scope jsonb;
 v_note text;
 v_expires timestamptz;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 if p_session_hash is null then
  perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_actor,false);
  perform public.rw_require_live_actor_v1(p_tenant,p_branch,p_approver,false);
 else
  -- Serialize revocation against this transaction. No caller may supply
  -- an owner identity for a warehouse employee or a manufactured PIN approval.
  perform public.rw_inventory_lock_scope_v1(p_tenant,p_branch,p_actor,p_session_hash);
  v_scope:=public.rw_inventory_session_scope_v1(p_branch,p_session_hash);
  if v_scope is null or v_scope->>'tenantId'<>p_tenant::text or v_scope->>'userId'<>p_actor::text or p_approver is distinct from p_actor or p_kind is distinct from 'count_adjustment' or p_opening_unit_cost is not null or p_reason is distinct from ('INVENTORY_PIN_SESSION_COUNT:'||(v_scope->>'role')) or p_evidence is distinct from ('inventory-request:'||p_request::text) then raise exception 'RW_FORBIDDEN';end if;
 end if;
 if not exists(select 1 from public.rw_live_branch_release where tenant_id=p_tenant and branch_id=p_branch and stage='readiness' and catalog_enabled and branch_stock_adjustment_enabled) then
  raise exception 'RW_BRANCH_STOCK_NOT_ENABLED';
 end if;
 if p_product is null or p_request is null or p_kind is null or p_kind not in ('opening_balance','count_adjustment')
  or p_delta is null or p_delta=0 or abs(p_delta::bigint)>999999999
  or p_reason is null or length(btrim(p_reason)) not between 1 and 500
  or p_evidence is null or length(btrim(p_evidence)) not between 3 and 120 then raise exception 'RW_INVALID_STOCK_ADJUSTMENT';end if;
 if p_kind='opening_balance' then
  if p_delta<=0 or p_opening_unit_cost is null or p_opening_unit_cost<=0 or p_opening_unit_cost>9999999999.99 or p_opening_unit_cost<>round(p_opening_unit_cost,2) then
   raise exception 'RW_INVALID_STOCK_ADJUSTMENT';
  end if;
 elsif p_opening_unit_cost is not null then raise exception 'RW_INVALID_STOCK_ADJUSTMENT';end if;
 v_command:=jsonb_build_object('operation','branch_stock_adjustment','branch',p_branch,'approver',p_approver,'kind',p_kind,'product',p_product,'delta',p_delta,'opening_unit_cost',p_opening_unit_cost,'reason',btrim(p_reason),'evidence',btrim(p_evidence));
 -- Reuse the tenant-wide append-only RW command ledger and its request lock.
 -- A generic sales-retention purge of stock_movements must not permit replay.
 perform pg_advisory_xact_lock(hashtextextended(p_tenant::text||':'||p_request::text,0));
 select * into v_prior from public.rw_warehouse_commands where tenant_id=p_tenant and request_id=p_request;
 if found then
  if v_prior.actor_id is distinct from p_actor or v_prior.payload is distinct from v_command
    or jsonb_typeof(v_prior.result) is distinct from 'object' then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return v_prior.result||jsonb_build_object('duplicate_request',true);
 end if;
 if exists(select 1 from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and request_id=v_request)
 then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
 perform 1 from public.products where id=p_product and tenant_id=p_tenant and branch_id=p_branch and is_active and deleted_at is null and stock_deduction_mode='recipe_deduction' for update;
 if not found then raise exception 'RW_STOCK_PRODUCT_NOT_FOUND';end if;
 if (select count(*) from public.recipes where product_id=p_product)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 select i.* into v_ingredient from public.recipes r join public.ingredients i on i.id=r.ingredient_id
  where r.product_id=p_product and r.tenant_id=p_tenant and r.branch_id=p_branch
   and i.tenant_id=p_tenant and i.branch_id=p_branch and i.base_unit='piece' and i.name like 'STOCK:%'
   and r.quantity_per_item=1 and not r.applies_when_takeaway_only for update of i;
 if not found or (select count(*) from public.recipes where ingredient_id=v_ingredient.id)<>1 then raise exception 'RW_STOCK_MAPPING_REVIEW';end if;
 if v_ingredient.quantity_on_hand<0 or v_ingredient.quantity_on_hand<>trunc(v_ingredient.quantity_on_hand)
  or v_ingredient.avg_unit_cost<0 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
 v_next_qty:=v_ingredient.quantity_on_hand+p_delta;
 if v_next_qty<0 then raise exception 'RW_INSUFFICIENT_STOCK';end if;
 if v_next_qty>999999999 then raise exception 'RW_INVALID_STOCK_ADJUSTMENT';end if;
 if p_kind='opening_balance' then
  -- Only a zero, uncosted SKU without prior movements. Verified opening evidence is mandatory.
  if v_ingredient.quantity_on_hand<>0 or v_ingredient.avg_unit_cost<>0
    or exists(select 1 from public.stock_movements where tenant_id=p_tenant and branch_id=p_branch and ingredient_id=v_ingredient.id)
    or exists(select 1 from public.rw_warehouse_commands where tenant_id=p_tenant and payload->>'operation'='branch_stock_adjustment' and payload->>'branch'=p_branch::text and payload->>'product'=p_product::text)
  then raise exception 'RW_OPENING_BALANCE_NOT_ALLOWED';end if;
  v_next_cost:=p_opening_unit_cost;
 else
  -- Count corrections use the verified existing carrying cost; never invent cost.
  if v_ingredient.avg_unit_cost<=0 then raise exception 'RW_STOCK_VALUATION_REVIEW';end if;
  v_next_cost:=v_ingredient.avg_unit_cost;
 end if;
 v_result:=jsonb_build_object('movement_id',v_movement_id,'product_id',p_product,
  'quantity_before',v_ingredient.quantity_on_hand,'quantity_after',v_next_qty,
  'unit_cost_before',v_ingredient.avg_unit_cost,'unit_cost_after',v_next_cost,
  'value_before',v_ingredient.quantity_on_hand*v_ingredient.avg_unit_cost,
  'value_after',v_next_qty*v_next_cost,'duplicate_request',false);
 -- Match the existing production trigger: approval target MUST be the exact movement ID.
 -- Approval, balance update, movement and consumption are one atomic transaction.
 v_expires:=clock_timestamp()+interval '5 minutes';
 v_note:=case when p_session_hash is null then jsonb_build_object('command',v_command,'result',v_result)::text else jsonb_build_object('command',v_command,'result',v_result,'authorization','inventory_role_pin_session')::text end;
 if p_session_hash is not null and v_scope->>'role'='warehouse_staff' then
  perform set_config('rw.inventory_count_authorization_v1',jsonb_build_object('approvalId',v_approval_id,'movementId',v_movement_id,'tenantId',p_tenant,'branchId',p_branch,'actorId',p_actor,'note',v_note,'expiresAt',v_expires::text,'sessionHash',p_session_hash)::text,true);
 end if;
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,action,requested_by,approved_by,target_table,target_id,note,expires_at)
 values(v_approval_id,p_tenant,p_branch,'stock_adjustment',p_actor,p_approver,'stock_movements',v_movement_id,v_note,v_expires);
 update public.ingredients set quantity_on_hand=v_next_qty,avg_unit_cost=v_next_cost
  where id=v_ingredient.id and tenant_id=p_tenant and branch_id=p_branch;
 insert into public.stock_movements(id,tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,ref_table,ref_id,approval_id,created_by,request_id)
 values(v_movement_id,p_tenant,p_branch,v_ingredient.id,'manual_adjustment',p_delta,btrim(p_reason),'products',p_product,v_approval_id,p_actor,v_request);
 update public.manager_pin_approvals set consumed_at=clock_timestamp() where id=v_approval_id;
 if p_session_hash is not null and v_scope->>'role'='warehouse_staff' then
  perform set_config('rw.inventory_count_authorization_v1','',true);
 end if;
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(p_tenant,p_request,p_actor,v_command,v_result);
 return v_result;
end $rw$;
revoke all on function public.rw_inventory_stock_core_v2(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_stock_core_v2(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text,text) to service_role;
create or replace function public.rw_live_branch_stock_adjust_v1(
 p_tenant uuid,p_branch uuid,p_product uuid,p_actor uuid,p_request uuid,
 p_approver uuid,p_kind text,p_delta integer,p_opening_unit_cost numeric,p_reason text,p_evidence text
) returns jsonb language sql security invoker set search_path=pg_catalog,public as $legacy$
 select public.rw_inventory_stock_core_v2(p_tenant,p_branch,p_product,p_actor,p_request,p_approver,p_kind,p_delta,p_opening_unit_cost,p_reason,p_evidence,null);
$legacy$;
revoke all on function public.rw_live_branch_stock_adjust_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rw_live_branch_stock_adjust_v1(uuid,uuid,uuid,uuid,uuid,uuid,text,integer,numeric,text,text) to service_role;

create function public.rw_inventory_count_adjust_v1(b uuid,h text,p uuid,r uuid,d integer)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $count$
declare scope jsonb; result jsonb; actor uuid;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 scope:=public.rw_inventory_session_scope_v1(b,h);
 if scope is null then raise exception 'RW_FORBIDDEN';end if;
 actor:=(scope->>'userId')::uuid;
 result:=public.rw_inventory_stock_core_v2((scope->>'tenantId')::uuid,b,p,actor,r,actor,'count_adjustment',d,null,'INVENTORY_PIN_SESSION_COUNT:'||(scope->>'role'),'inventory-request:'||r::text,h);
 return jsonb_build_object('productId',result->>'product_id','quantityBefore',result->'quantity_before','quantityAfter',result->'quantity_after','duplicateRequest',result->'duplicate_request','movementId',result->>'movement_id');
end $count$;
revoke all on function public.rw_inventory_count_adjust_v1(uuid,text,uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_count_adjust_v1(uuid,text,uuid,uuid,integer) to service_role;

-- Candidate only. Dedicated inventory session permits non-price edits of an
-- existing product. Creation, prices, valuation, deletion and approvals stay
-- in their existing owner/manager workflows.
create function public.rw_inventory_catalog_edit_v1(b uuid,h text,p uuid,v timestamptz,n text,c text,r uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $edit$
declare s jsonb; t uuid; a uuid; old public.products%rowtype; prior public.rw_warehouse_commands%rowtype; cmd jsonb; res jsonb;
begin
 if current_user<>'service_role' then raise exception 'RW_FORBIDDEN';end if;
 if p is null or v is null or r is null or n is null or c is null or length(btrim(n)) not between 1 and 120 or length(btrim(c)) not between 1 and 80 then raise exception 'RW_INVALID_CATALOG';end if;
 s:=public.rw_inventory_session_scope_v1(b,h);
 if s is null then raise exception 'RW_FORBIDDEN';end if;
 t:=(s->>'tenantId')::uuid;a:=(s->>'userId')::uuid;
 perform public.rw_inventory_lock_scope_v1(t,b,a,h);
 s:=public.rw_inventory_session_scope_v1(b,h);
 if s is null or s->>'tenantId'<>t::text or s->>'userId'<>a::text then raise exception 'RW_FORBIDDEN';end if;
 cmd:=jsonb_build_object('operation','inventory_catalog_edit','branch',b,'product',p,'version',v,'name',btrim(n),'category',btrim(c));
 perform pg_advisory_xact_lock(hashtextextended(t::text||':'||r::text,0));
 select * into prior from public.rw_warehouse_commands where tenant_id=t and request_id=r;
 if found then
  if prior.actor_id is distinct from a or prior.payload is distinct from cmd then raise exception 'RW_STOCK_REQUEST_CONFLICT';end if;
  return prior.result||jsonb_build_object('duplicateRequest',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('rw_catalog:'||t::text||':'||b::text,0));
 select * into old from public.products where tenant_id=t and branch_id=b and id=p and is_active and deleted_at is null for update;
 if not found or old.updated_at is distinct from v then raise exception 'RW_CATALOG_CONFLICT';end if;
 if exists(select 1 from public.products x where x.tenant_id=t and x.branch_id=b and x.id<>p and x.is_active and x.deleted_at is null and lower(btrim(x.name))=lower(btrim(n))) then raise exception 'RW_DUPLICATE_NAME';end if;
 -- Select only an existing category. Do not silently create master records.
 if not exists(select 1 from public.product_categories x where x.tenant_id=t and x.branch_id=b and x.name=btrim(c)) then raise exception 'RW_CATEGORY_NOT_FOUND';end if;
 update public.products set name=btrim(n),category=btrim(c),updated_at=clock_timestamp() where id=p and tenant_id=t and branch_id=b
 returning jsonb_build_object('productId',id,'sku',sku,'name',name,'category',category,'version',updated_at,'duplicateRequest',false) into res;
 insert into public.rw_warehouse_commands(tenant_id,request_id,actor_id,payload,result) values(t,r,a,cmd,res);
 return res;
end $edit$;
revoke all on function public.rw_inventory_catalog_edit_v1(uuid,text,uuid,timestamptz,text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rw_inventory_catalog_edit_v1(uuid,text,uuid,timestamptz,text,text,uuid) to service_role;

commit;
