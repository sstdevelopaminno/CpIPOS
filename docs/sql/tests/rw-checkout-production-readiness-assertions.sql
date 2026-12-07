\set ON_ERROR_STOP on
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
-- Minimal live-column projection only; no schema or data changes survive rollback.
alter table public.shifts add column device_code text;
create table public.branch_devices(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,device_code text not null,status text not null,is_active boolean not null,is_locked boolean not null);
create table public.pos_sessions(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,user_id uuid not null,role text not null,device_id uuid,device_code text,shift_id uuid,status text not null,expires_at timestamptz not null,revoked_at timestamptz);
create table public.pos_user_device_scopes(tenant_id uuid not null,branch_id uuid not null,user_id uuid not null,scope_mode text not null,device_id uuid);
create table public.tenant_subscription_runtime(tenant_id uuid primary key,access_locked boolean not null,expires_at timestamptz,lock_reason text);
grant select on public.branch_devices,public.pos_sessions,public.pos_user_device_scopes,public.tenant_subscription_runtime to service_role;
\ir ../rw-checkout-production-readiness-candidate.sql
insert into public.branch_devices values('00000000-0000-0000-0000-000000000990','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','FIXTURE-POS','active',true,false);
insert into public.shifts(id,tenant_id,branch_id,status,device_code) values('00000000-0000-0000-0000-000000000991','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open','FIXTURE-POS');
insert into public.pos_sessions values('00000000-0000-0000-0000-000000000992','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','owner','00000000-0000-0000-0000-000000000990','FIXTURE-POS','00000000-0000-0000-0000-000000000991','active',now()+interval '1 hour',null);
insert into public.pos_user_device_scopes values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','single_device','00000000-0000-0000-0000-000000000990');
insert into public.tenant_subscription_runtime values('00000000-0000-0000-0000-000000000001',false,now()+interval '1 hour',null);
-- Ensure registry fixture starts unenrolled without touching any live record.
delete from public.rw_live_branch_release where tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011';
set local role service_role;
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';s uuid:='00000000-0000-0000-0000-000000000992';r jsonb;
begin
 r:=public.rw_checkout_readiness_candidate(t,b,a,s);
 if not(r @> '{"eligible":true,"readiness_enrolled":false,"checkout_write_enabled":false,"payment_write_enabled":false,"document_write_enabled":false,"print_enqueue_enabled":false,"production_release_authorized":false}') then raise exception 'RW_DEFAULT_DENY_FAILED';end if;
 if has_function_privilege('anon','public.rw_checkout_readiness_candidate(uuid,uuid,uuid,uuid)','execute') or has_function_privilege('authenticated','public.rw_checkout_readiness_candidate(uuid,uuid,uuid,uuid)','execute') then raise exception 'RW_BROWSER_EXECUTE_GRANTED';end if;
 begin perform public.rw_checkout_readiness_candidate(t,b,a,'00000000-0000-0000-0000-000000000999');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_SESSION_INVALID' then raise;end if;end;
 begin perform public.rw_checkout_readiness_candidate(t,'00000000-0000-0000-0000-000000000012',a,s);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
end $test$;
reset role;
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','SYNTHETIC review');
set local role service_role;
do $test$ declare r jsonb;
begin
 r:=public.rw_checkout_readiness_candidate('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000992');
 if not(r @> '{"readiness_enrolled":true,"checkout_write_enabled":false,"payment_write_enabled":false,"document_write_enabled":false,"print_enqueue_enabled":false,"production_release_authorized":false}') then raise exception 'RW_ENROLMENT_ENABLED_WRITE';end if;
end $test$;
reset role;
-- Each mutation is in a subtransaction, and the expected denial rolls it back.
do $negative$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';s uuid:='00000000-0000-0000-0000-000000000992';c record;
begin
 for c in select * from (values
 ('update public.pos_sessions set revoked_at=now()','RW_SESSION_INVALID'),
 ('update public.pos_sessions set expires_at=now()-interval ''1 second''','RW_SESSION_INVALID'),
 ('update public.pos_sessions set role=''manager''','RW_SESSION_INVALID'),
 ('update public.branch_devices set is_locked=true','RW_DEVICE_INVALID'),
 ('update public.pos_sessions set device_code=''WRONG''','RW_DEVICE_INVALID'),
 ('delete from public.pos_user_device_scopes','RW_DEVICE_SCOPE_DENIED'),
 ('insert into public.pos_user_device_scopes select * from public.pos_user_device_scopes','RW_DEVICE_SCOPE_DENIED'),
 ('update public.pos_user_device_scopes set device_id=''00000000-0000-0000-0000-000000000999''','RW_DEVICE_SCOPE_DENIED'),
 ('update public.shifts set status=''closed'' where id=''00000000-0000-0000-0000-000000000991''','RW_SHIFT_INVALID'),
 ('update public.shifts set device_code=''WRONG'' where id=''00000000-0000-0000-0000-000000000991''','RW_SHIFT_INVALID'),
 ('update public.tenant_subscription_runtime set access_locked=true','RW_SUBSCRIPTION_RUNTIME_DENIED'),
 ('delete from public.tenant_subscription_runtime','RW_SUBSCRIPTION_RUNTIME_DENIED'),
 ('update public.tenant_subscription_contracts set status=''cancelled'' where tenant_id=''00000000-0000-0000-0000-000000000001''','RW_THB_REQUIRED')
 ) v(command,expected) loop
 begin
 execute c.command;
 perform public.rw_checkout_readiness_candidate(t,b,a,s);
 raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>c.expected then raise exception 'RW_NEGATIVE_FAILED: %, expected %, got %',c.command,c.expected,sqlerrm;end if;end;
 end loop;
end $negative$;
rollback;
select 'RW PRODUCTION READINESS / SESSION DEVICE SHIFT DEFAULT DENY PASSED';
