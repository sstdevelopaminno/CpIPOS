\set ON_ERROR_STOP on
begin;
do $guard$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $guard$;
-- Test enrolment only in disposable fixture. No seed in migration candidate.
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref) values
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','disabled','00000000-0000-0000-0000-000000000032','SYNTHETIC review');
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';r jsonb;
begin
 r:=public.rw_live_readiness_v1(t,b,a);
 if r->>'readiness_enrolled'<>'false' or r->>'checkout_write_enabled'<>'false' or r->>'production_release_authorized'<>'false' then raise exception 'RW_DEFAULT_DENY';end if;
 if has_table_privilege('service_role','public.rw_live_branch_release','INSERT') or has_table_privilege('service_role','public.rw_live_branch_release','UPDATE') or has_table_privilege('authenticated','public.rw_live_branch_release','SELECT') or has_function_privilege('authenticated','public.rw_live_readiness_v1(uuid,uuid,uuid)','EXECUTE') then raise exception 'RW_LIVE_GRANT_INVALID';end if;
 begin perform public.rw_live_readiness_v1(t,'00000000-0000-0000-0000-000000000012',a);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
end $test$;
reset role;
update public.rw_live_branch_release set stage='readiness';
set local role service_role;
do $test$
declare r jsonb;
begin
 r:=public.rw_live_readiness_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031');
 if r->>'readiness_enrolled'<>'true' or r->>'warehouse_write_enabled'<>'false' or r->>'checkout_write_enabled'<>'false' or r->>'finance_write_enabled'<>'false' then raise exception 'RW_READINESS_NOT_WRITE';end if;
end $test$;
reset role;
update public.tenant_subscription_contracts set status='cancelled' where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $test$ begin
 begin perform public.rw_live_readiness_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_THB_REQUIRED' then raise;end if;end;
end $test$;
rollback;
select 'RW SHARED DATABASE RELEASE FENCE PASSED';
