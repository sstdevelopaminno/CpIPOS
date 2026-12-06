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
