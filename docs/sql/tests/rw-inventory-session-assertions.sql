\set ON_ERROR_STOP on
-- Disposable fixture; all business transactions roll back.
\ir rw-warehouse-fixture.sql
\ir ../rw-live-branch-release-candidate.sql
alter table public.users_profiles add column pin_hash text,add column archived_at timestamptz,add column platform_role text not null default 'tenant_user';
alter table public.products add column name text not null default 'Fixture product',add column category text not null default 'General',add column updated_at timestamptz not null default now(),add column price numeric not null default 123,add column metadata jsonb not null default '{"rw_wholesale_price":99}';
create table public.product_categories(tenant_id uuid,branch_id uuid,name text,primary key(tenant_id,branch_id,name));
insert into public.product_categories values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','General');
grant select on public.product_categories to service_role;
alter table public.rw_live_branch_release add column catalog_enabled boolean not null default false;
create table public.pos_sessions(id uuid primary key default gen_random_uuid(),user_id uuid not null,role text not null,status text not null);
create table public.pos_user_profiles(tenant_id uuid not null,user_id uuid not null,employee_code text not null,primary key(tenant_id,user_id),unique(tenant_id,employee_code));
create table public.pos_user_device_scopes(tenant_id uuid not null,branch_id uuid not null,user_id uuid not null,scope_mode text not null,device_id uuid,primary key(tenant_id,branch_id,user_id));
create table public.tenant_data_lifecycle(tenant_id uuid primary key,lifecycle_status text,data_home text,desired_data_home text,migration_status text,access_locked boolean);
create table public.tenant_subscription_runtime(tenant_id uuid primary key,lifecycle_status text,access_locked boolean,expires_at timestamptz);
create table public.rw_warehouse_commands(tenant_id uuid not null,request_id uuid not null,actor_id uuid not null,payload jsonb not null,result jsonb not null,primary key(tenant_id,request_id));
grant select on public.pos_user_profiles,public.pos_user_device_scopes,public.tenant_data_lifecycle,public.tenant_subscription_runtime to service_role;
grant select,insert on public.rw_warehouse_commands to service_role;
\ir ../rw-live-branch-stock-adjustment-candidate.sql
alter type public.approval_action add value if not exists 'cancel_bill';
create schema auth;
create schema app;
create table public.pos_user_approval_permissions(tenant_id uuid,branch_id uuid,user_id uuid,action public.approval_action,is_enabled boolean);
grant select on public.pos_user_approval_permissions to service_role;
create or replace function app.enforce_approval_approver_role() returns trigger language plpgsql set search_path=pg_catalog,public,app as $approval_guard$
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

  raise exception 'Approver is not authorized for this action in the same branch.';
end;
$approval_guard$;

create trigger trg_manager_pin_approval_guard before insert or update on public.manager_pin_approvals for each row execute function app.enforce_approval_approver_role();
create function auth.uid() returns uuid language sql stable as $uid$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $uid$;
create function app.is_it_admin() returns boolean language sql stable as $admin$ select false $admin$;
-- Package install must occur before the test transaction starts. The enum
-- commits separately, as required by PostgreSQL.
\if :{?enum_file}
\i :enum_file
\i :bundle_file
\else
\ir ../release/rw-warehouse-staff-role-enum-candidate.sql
\ir ../release/rw-inventory-session-candidate.sql
\ir ../release/rw-warehouse-staff-auth-boundary-candidate.sql
\ir ../release/rw-warehouse-staff-role-fence-candidate.sql
\ir ../release/rw-inventory-approval-guard-candidate.sql
\ir ../release/rw-inventory-count-writer-candidate.sql
\ir ../release/rw-inventory-catalog-candidate.sql
\endif
do $inactive$begin
 if exists(select 1 from public.rw_inventory_sessions_v1) or exists(select 1 from public.rw_inventory_login_limits_v1) or exists(select 1 from public.user_branch_roles where role::text='warehouse_staff') then raise exception 'RW690_UNEXPECTED_ACTIVATION';end if;
end $inactive$;
select 'RW690_INACTIVE_INSTALL_PASS';
begin;
grant usage on schema app,auth to authenticated,service_role;
revoke execute on function app.has_branch_access(uuid,uuid),app.has_tenant_access(uuid),app.has_role(uuid,uuid,public.branch_role[]) from public,anon,service_role;
grant execute on function app.has_branch_access(uuid,uuid),app.has_tenant_access(uuid),app.has_role(uuid,uuid,public.branch_role[]) to authenticated;
create function public.rw_inventory_fixture_guard() returns trigger language plpgsql as $guard$
begin
 if new.movement_type='manual_adjustment' and not exists(select 1 from public.manager_pin_approvals a where a.id=new.approval_id and a.action='stock_adjustment' and a.target_table='stock_movements' and a.target_id=new.id and a.expires_at>now()) then raise exception 'RW_APPROVAL_REQUIRED';end if;
 return new;
end $guard$;
create trigger rw_inventory_fixture_guard before insert on public.stock_movements for each row execute function public.rw_inventory_fixture_guard();
insert into public.users_profiles(id,pin_hash) values('00000000-0000-0000-0000-000000000033','fixture-hash'),('00000000-0000-0000-0000-000000000034','fixture-hash');
update public.users_profiles set pin_hash='fixture-hash' where id in ('00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000032');
insert into public.user_branch_roles(tenant_id,branch_id,user_id,role) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000033','warehouse_staff'),('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000034','warehouse_staff');
insert into public.pos_user_profiles values
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000031','0001'),
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000032','0002'),
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000033','0003'),('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000034','0004');
insert into public.pos_user_device_scopes select r.tenant_id,r.branch_id,r.user_id,'all_devices',null from public.user_branch_roles r;
insert into public.tenant_data_lifecycle values('00000000-0000-0000-0000-000000000001','active','primary','primary','idle',false);
insert into public.tenant_subscription_runtime values('00000000-0000-0000-0000-000000000001','active',false,now()+interval '1 day');
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref,catalog_enabled,branch_stock_adjustment_enabled) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','synthetic inventory role',true,true);
do $acl$begin
 if has_table_privilege('authenticated','public.rw_inventory_sessions_v1','SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('anon','public.rw_inventory_login_limits_v1','SELECT,INSERT,UPDATE,DELETE') or has_function_privilege('authenticated','public.rw_inventory_count_adjust_v1(uuid,text,uuid,uuid,integer)','EXECUTE') or has_function_privilege('anon','public.rw_inventory_login_admit_v1(uuid,text)','EXECUTE') or has_column_privilege('service_role','public.rw_live_branch_release','branch_stock_adjustment_enabled','UPDATE') then raise exception 'RW_INVENTORY_ACL';end if;
 begin insert into public.pos_sessions(user_id,role,status) values('00000000-0000-0000-0000-000000000033','staff','active');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVENTORY_ONLY' then raise;end if;end;
 begin insert into public.user_branch_roles(tenant_id,branch_id,user_id,role) values('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000033','manager');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_WAREHOUSE_SEPARATE_IDENTITY' then raise;end if;end;
end $acl$;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000033',true);
do $auth_boundary$
begin
 if app.has_branch_access('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011') or app.has_tenant_access('00000000-0000-0000-0000-000000000001') or app.has_role('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',array['warehouse_staff'::public.branch_role]) then raise exception 'RW_WAREHOUSE_AUTH_SCOPE_LEAK';end if;
end $auth_boundary$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000031',true);
do $auth_owner$
begin
 if not app.has_branch_access('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011') or not app.has_tenant_access('00000000-0000-0000-0000-000000000001') or not app.has_role('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',array['owner'::public.branch_role]) then raise exception 'RW_OWNER_AUTH_REGRESSION';end if;
end $auth_owner$;
reset role;
select 'RW_WAREHOUSE_AUTH_SCOPE_DENIAL_OWNER_REGRESSION_PASS';
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; other uuid:='00000000-0000-0000-0000-000000000012'; owner_id uuid:='00000000-0000-0000-0000-000000000031'; a uuid:='00000000-0000-0000-0000-000000000033'; p uuid:='00000000-0000-0000-0000-000000000041'; req uuid:=gen_random_uuid(); h text:=repeat('a',64); fp text:=encode(sha256(convert_to('fixture-hash','UTF8')),'hex'); r jsonb; retry jsonb; n integer; v timestamptz; edit_req uuid:=gen_random_uuid();
begin
 if not public.rw_warehouse_staff_provision_ready_v1(t,b,owner_id) then raise exception 'RW_OWNER_PROVISION';end if;
 if public.rw_inventory_login_admit_v1(other,'0003') is not null or public.rw_inventory_login_admit_v1(b,'0002') is not null then raise exception 'RW_LOGIN_SCOPE';end if;
 r:=public.rw_inventory_login_admit_v1(b,'0003');if r->>'role' is distinct from 'warehouse_staff' then raise exception 'RW_LOGIN_ROLE';end if;
 if public.rw_inventory_session_issue_v1(b,a,h,repeat('b',64)) is not null then raise exception 'RW_FINGERPRINT';end if;
 if public.rw_inventory_session_issue_v1(b,a,h,fp) is null then raise exception 'RW_SESSION_ISSUE';end if;
 if public.rw_inventory_session_scope_v1(other,h) is not null then raise exception 'RW_SESSION_SCOPE';end if;
 r:=public.rw_inventory_lookup_v1(b,h,'A');
 if r->>'quantity' is distinct from '10' or r->>'canAdjust' is distinct from 'true' or r ? 'cost' then raise exception 'RW_LOOKUP:%',r;end if;
 if public.rw_inventory_lookup_v1(b,h,'B')->>'canAdjust' is distinct from 'false' then raise exception 'RW_UNCOSTED_LOOKUP';end if;
 -- Warehouse role is never a general approver, even if a session exists.
 begin
  insert into public.manager_pin_approvals(id,tenant_id,branch_id,requested_by,approved_by,action,target_table,target_id,note,expires_at)
  values(gen_random_uuid(),t,b,a,a,'stock_adjustment','stock_movements',gen_random_uuid(),'forged',now()+interval '5 minutes');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'Approver is not authorized for this action in the same branch.' then raise;end if;end;
 r:=public.rw_inventory_count_adjust_v1(b,h,p,req,3);
 if nullif(current_setting('rw.inventory_count_authorization_v1',true),'') is not null then raise exception 'RW_COUNT_PERMIT_NOT_CLEARED';end if;
 if not exists(select 1 from public.manager_pin_approvals x where x.target_id=(r->>'movementId')::uuid and x.approved_by=a and x.requested_by=a and x.consumed_at is not null and x.note::jsonb->>'authorization'='inventory_role_pin_session') then raise exception 'RW_COUNT_AUTHORIZATION_NOT_CONSUMED';end if;
 begin
  update public.manager_pin_approvals set note='forged' where target_id=(r->>'movementId')::uuid;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'Approver is not authorized for this action in the same branch.' then raise;end if;end;
 retry:=public.rw_inventory_count_adjust_v1(b,h,p,req,3);
 if r->>'quantityAfter' is distinct from '13' or retry->>'duplicateRequest' is distinct from 'true' or r->>'movementId' is distinct from retry->>'movementId' then raise exception 'RW_COUNT_REPLAY:%',r;end if;
 begin perform public.rw_inventory_count_adjust_v1(b,h,p,req,4);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_STOCK_REQUEST_CONFLICT' then raise;end if;end;
 begin perform public.rw_inventory_count_adjust_v1(b,h,p,gen_random_uuid(),-14);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INSUFFICIENT_STOCK' then raise;end if;end;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b,p,a,gen_random_uuid(),owner_id,'count_adjustment',1,null,'count','fixture');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 r:=public.rw_inventory_count_adjust_v1(b,h,p,gen_random_uuid(),-2);
 if r->>'quantityAfter' is distinct from '11' then raise exception 'RW_COUNT_SUBTRACT';end if;
 r:=public.rw_live_branch_stock_adjust_v1(t,b,p,owner_id,gen_random_uuid(),owner_id,'count_adjustment',1,null,'legacy count','fixture');
 if r->>'quantity_after' is distinct from '12' then raise exception 'RW_LEGACY_REGRESSION';end if;
 select updated_at into v from public.products where id=p;
 r:=public.rw_inventory_catalog_edit_v1(b,h,p,v,'Renamed product','General',edit_req);
 retry:=public.rw_inventory_catalog_edit_v1(b,h,p,v,'Renamed product','General',edit_req);
 if r->>'name' is distinct from 'Renamed product' or retry->>'duplicateRequest' is distinct from 'true' or (select price from public.products where id=p)<>123 or (select metadata->>'rw_wholesale_price' from public.products where id=p)<>'99' then raise exception 'RW_CATALOG_EDIT_REGRESSION';end if;
 begin perform public.rw_inventory_catalog_edit_v1(b,h,p,v,'Stale edit','General',gen_random_uuid());raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CATALOG_CONFLICT' then raise;end if;end;
 begin perform public.rw_inventory_catalog_edit_v1(other,h,p,v,'Wrong branch','General',gen_random_uuid());raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_FORBIDDEN' then raise;end if;end;
 for n in 1..4 loop if public.rw_inventory_login_admit_v1(b,'0003') is null then raise exception 'RW_THROTTLE_EARLY';end if;end loop;
 if public.rw_inventory_login_admit_v1(b,'0003') is not null then raise exception 'RW_THROTTLE_BYPASS';end if;
end $test$;
reset role;
-- Entitlement regression: model an unexpired trial with stale expired
-- lifecycle, then a correctly classified trial. Neither grants Warehouse.
-- The existing active session must also lose access while the gate is closed.
savepoint lifecycle_entitlement_fixture;
update public.tenant_subscription_contracts set status='trial',ended_at=clock_timestamp()+interval '7 days'
 where tenant_id='00000000-0000-0000-0000-000000000001';
update public.tenant_data_lifecycle set lifecycle_status='expired',access_locked=false
 where tenant_id='00000000-0000-0000-0000-000000000001';
update public.tenant_subscription_runtime set lifecycle_status='expired',access_locked=false,expires_at=clock_timestamp()+interval '7 days'
 where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $stale_trial$
declare b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000033';
begin
 if exists(select 1 from public.rw_inventory_actor_v1(b,a))
 or public.rw_inventory_session_scope_v1(b,repeat('a',64)) is not null
 or public.rw_inventory_lookup_v1(b,repeat('a',64),'A') is not null
 or public.rw_inventory_session_issue_v1(b,a,repeat('d',64),encode(sha256(convert_to('fixture-hash','UTF8')),'hex')) is not null
 then raise exception 'RW_STALE_TRIAL_ENTITLEMENT_BYPASS';end if;
end $stale_trial$;
reset role;
update public.tenant_data_lifecycle set lifecycle_status='trial' where tenant_id='00000000-0000-0000-0000-000000000001';
update public.tenant_subscription_runtime set lifecycle_status='trial' where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $valid_trial$
declare b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000033';
begin
 if exists(select 1 from public.rw_inventory_actor_v1(b,a))
 or public.rw_inventory_session_scope_v1(b,repeat('a',64)) is not null
 or public.rw_inventory_session_issue_v1(b,a,repeat('d',64),encode(sha256(convert_to('fixture-hash','UTF8')),'hex')) is not null
 then raise exception 'RW_VALID_TRIAL_UNAPPROVED_ENTITLEMENT';end if;
end $valid_trial$;
reset role;
rollback to savepoint lifecycle_entitlement_fixture;
release savepoint lifecycle_entitlement_fixture;
set local role service_role;
do $restored_fixture$
begin
 if public.rw_inventory_session_scope_v1('00000000-0000-0000-0000-000000000011',repeat('a',64)) is null then
 raise exception 'RW_ACTIVE_ENTITLEMENT_REGRESSION';end if;
end $restored_fixture$;
reset role;
select 'RW_STALE_AND_VALID_TRIAL_ENTITLEMENT_DENIAL_PASS';
update public.users_profiles set pin_hash='changed-fixture-hash' where id='00000000-0000-0000-0000-000000000033';
set local role service_role;
do $revocation$begin
 if public.rw_inventory_session_scope_v1('00000000-0000-0000-0000-000000000011',repeat('a',64)) is not null then raise exception 'RW_PIN_REVOCATION';end if;
end $revocation$;
reset role;
select 'RW_INVENTORY_ROLE_SESSION_LOOKUP_COUNT_REPLAY_PASS';
select 'RW_INVENTORY_PRODUCTION_APPROVAL_ROLE_GUARD_PASS';
\if :{?multi_worker}
-- Only this disposable CI database commits fixture rows so independent
-- database connections can contend for the same stock row.
update public.users_profiles set pin_hash='fixture-hash' where id='00000000-0000-0000-0000-000000000033';
set local role service_role;
do $multi$begin
 if public.rw_inventory_session_issue_v1('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000034',repeat('c',64),encode(sha256(convert_to('fixture-hash','UTF8')),'hex')) is null then raise exception 'RW_SECOND_WORKER_LOGIN';end if;
end $multi$;
reset role;
commit;
\else
rollback;
\endif
