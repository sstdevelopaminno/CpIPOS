\set ON_ERROR_STOP on
-- Standalone synthetic shape; no full Primary equivalence or financial writes.
do $guard$ begin
 if current_database()<>'rw_mobile_trial_test' or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'CPI_RW_TRIAL_DISPOSABLE' then
  raise exception 'RW_TRIAL_DISPOSABLE_REQUIRED';
 end if;
end $guard$;
begin;
create schema app;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create table public.tenants(id uuid primary key,is_active boolean not null);
create table public.branches(id uuid primary key,tenant_id uuid not null,is_active boolean not null);
create table public.subscription_packages(id uuid primary key,code text);
create table public.tenant_subscription_contracts(id uuid primary key,tenant_id uuid,package_id uuid,status text,amount_per_cycle numeric,currency text,started_at timestamptz,ended_at timestamptz,metadata jsonb);
create table public.tenant_data_lifecycle(tenant_id uuid primary key,lifecycle_status text,data_home text,desired_data_home text,migration_status text,access_locked boolean,lock_reason text,payment_review_status text,trial_expires_at timestamptz);
create table public.tenant_subscription_runtime(tenant_id uuid primary key,lifecycle_status text,access_locked boolean,lock_reason text,expires_at timestamptz);
create table public.users_profiles(id uuid primary key,is_active boolean);
create table public.pos_sessions(id uuid primary key,tenant_id uuid,branch_id uuid,user_id uuid,device_id uuid,device_code text,shift_id uuid,role text,status text,expires_at timestamptz,revoked_at timestamptz,metadata jsonb);
create table public.branch_devices(id uuid primary key,tenant_id uuid,branch_id uuid,device_code text,status text,is_active boolean,is_locked boolean,metadata jsonb);
create table public.shifts(id uuid primary key,tenant_id uuid,branch_id uuid,device_code text,status text,opened_by uuid,metadata jsonb);
alter table public.shifts add column closed_by uuid,add column closed_at timestamptz;
create table public.user_branch_roles(tenant_id uuid,branch_id uuid,user_id uuid,role text);
create table public.pos_user_device_scopes(tenant_id uuid,branch_id uuid,user_id uuid,scope_mode text,device_id uuid);
create table public.rw_live_branch_release(tenant_id uuid,branch_id uuid,stage text);
create table public.rw_checkout_release(tenant_id uuid,branch_id uuid,checkout_enabled boolean,payment_enabled boolean,document_enabled boolean,print_enabled boolean);
create table app.rw_mobile_shared_release_v1(tenant_id uuid,branch_id uuid,primary key(tenant_id,branch_id));
\ir ../release/rw-mobile-trial-new-sale-boundary-draft.sql
\ir ../release/rw-mobile-trial-closed-shift-boundary-draft.sql
do $test$
declare t uuid:=gen_random_uuid();b uuid:=gen_random_uuid();a uuid:=gen_random_uuid();s uuid:=gen_random_uuid();d uuid:=gen_random_uuid();h uuid:=gen_random_uuid();pkg uuid:=gen_random_uuid();c uuid:=gen_random_uuid();
 expiry timestamptz:=clock_timestamp()+interval '2 hours'; x text; cnt int:=0;
 negatives text[];
begin
 insert into public.tenants values(t,true);
 insert into public.branches values(b,t,true);
 insert into public.subscription_packages values(pkg,'custom');
 insert into public.tenant_subscription_contracts values(c,t,pkg,'trial',0,'THB',now()-interval '1 day',expiry,jsonb_build_object('sales_modes',jsonb_build_object('retail_wholesale',true),'mobile_counter_pilot',jsonb_build_object('enabled',true,'trial_sales_enabled',true,'branch_ids',jsonb_build_array(b))));
 insert into public.tenant_data_lifecycle values(t,'trial','primary','primary','idle',false,null,'none',expiry);
 insert into public.tenant_subscription_runtime values(t,'trial',false,null,expiry);
 insert into public.users_profiles values(a,true);
 insert into public.pos_sessions values(s,t,b,a,d,'FIXTURE',h,'staff','active',expiry,null,'{"source":"mobile_counter_pilot"}');
 insert into public.branch_devices values(d,t,b,'FIXTURE','active',true,false,'{"mobile_counter":true}');
 insert into public.shifts values(h,t,b,'FIXTURE','open',a,jsonb_build_object('opened_via','mobile_counter_pilot','session_id',s));
 insert into public.user_branch_roles values(t,b,a,'staff');
 insert into public.pos_user_device_scopes values(t,b,a,'single_device',d);
 insert into public.rw_live_branch_release values(t,b,'readiness');
 insert into public.rw_checkout_release values(t,b,true,true,false,false);
 -- Hard-fenced enrollment denies; fixture only then inserts synthetic enrollment.
 if app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,s) then raise exception 'RW_TRIAL_UNENROLLED';end if;
 insert into app.rw_mobile_shared_release_v1 values(t,b);
 if not app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,s) then raise exception 'RW_TRIAL_VALID_DENIED';end if;
 if app.rw_mobile_trial_new_sale_eligible_v1(gen_random_uuid(),b,a,s) or app.rw_mobile_trial_new_sale_eligible_v1(t,gen_random_uuid(),a,s)
 or app.rw_mobile_trial_new_sale_eligible_v1(t,b,gen_random_uuid(),s) or app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,gen_random_uuid()) then raise exception 'RW_TRIAL_SCOPE_LEAK';end if;
 negatives:=array[
 'update public.tenant_subscription_contracts set status=''active''',
 'update public.tenant_subscription_contracts set amount_per_cycle=5000',
 'update public.tenant_subscription_contracts set ended_at=null',
 'update public.tenant_subscription_contracts set ended_at=clock_timestamp()-interval ''1 second''',
 'update public.tenant_subscription_contracts set metadata=metadata #- ''{mobile_counter_pilot,trial_sales_enabled}''',
 'update public.tenant_subscription_contracts set metadata=jsonb_set(metadata,''{mobile_counter_pilot,branch_ids}'',''[]'')',
 'update public.tenant_subscription_contracts set metadata=jsonb_set(metadata,''{sales_modes,dine_in}'',''true'')',
 'update public.tenant_data_lifecycle set lifecycle_status=''expired''',
 'update public.tenant_data_lifecycle set trial_expires_at=trial_expires_at+interval ''1 second''',
 'update public.tenant_data_lifecycle set payment_review_status=''under_review''',
 'update public.tenant_data_lifecycle set access_locked=true',
 'update public.tenant_data_lifecycle set data_home=''trial''',
 'update public.tenant_subscription_runtime set lifecycle_status=''expired''',
 'update public.tenant_subscription_runtime set expires_at=expires_at+interval ''1 second''',
 'update public.pos_sessions set revoked_at=clock_timestamp()',
 'update public.pos_sessions set role=''owner''',
 'update public.pos_sessions set metadata=''{}''',
 'update public.branch_devices set is_locked=true',
 'update public.shifts set status=''closed''',
 'update public.pos_user_device_scopes set device_id=gen_random_uuid()',
 'insert into public.user_branch_roles select * from public.user_branch_roles',
 'delete from app.rw_mobile_shared_release_v1',
 'update public.rw_checkout_release set payment_enabled=false',
 'update public.rw_checkout_release set document_enabled=true',
 'insert into public.tenant_subscription_contracts select gen_random_uuid(),tenant_id,package_id,status,amount_per_cycle,currency,started_at,ended_at,metadata from public.tenant_subscription_contracts'
 ];
 foreach x in array negatives loop
  begin
   execute x;
   if app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,s) then raise exception 'RW_TRIAL_NEGATIVE_ACCEPTED:%',cnt+1;end if;
   raise exception using errcode='ZX001',message='TEST_ROLLBACK';
  exception when sqlstate 'ZX001' then cnt:=cnt+1;end;
 end loop;
 if not app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,s) then raise exception 'RW_TRIAL_NEGATIVE_ROLLBACK';end if;
 if has_function_privilege('service_role','app.rw_mobile_trial_new_sale_eligible_v1(uuid,uuid,uuid,uuid)','execute')
 or has_function_privilege('anon','app.rw_mobile_trial_new_sale_eligible_v1(uuid,uuid,uuid,uuid)','execute')
 or has_function_privilege('authenticated','app.rw_mobile_trial_new_sale_eligible_v1(uuid,uuid,uuid,uuid)','execute') then raise exception 'RW_TRIAL_ACL';end if;
 if app.rw_mobile_trial_closed_shift_eligible_v1(t,b,a,s,h) then raise exception 'RW_TRIAL_CLOSED_WHILE_OPEN';end if;
 update public.shifts set status='closed',closed_by=a,closed_at=clock_timestamp() where id=h;
 update public.pos_sessions set shift_id=null where id=s;
 if app.rw_mobile_trial_new_sale_eligible_v1(t,b,a,s) or not app.rw_mobile_trial_closed_shift_eligible_v1(t,b,a,s,h) then raise exception 'RW_TRIAL_CLOSED_BOUNDARY';end if;
 if app.rw_mobile_trial_closed_shift_eligible_v1(t,b,a,s,gen_random_uuid()) or app.rw_mobile_trial_closed_shift_eligible_v1(t,gen_random_uuid(),a,s,h) or app.rw_mobile_trial_closed_shift_eligible_v1(t,b,a,gen_random_uuid(),h) then raise exception 'RW_TRIAL_CLOSED_SCOPE_LEAK';end if;
 update public.tenant_subscription_runtime set expires_at=clock_timestamp()-interval '1 second' where tenant_id=t;
 if app.rw_mobile_trial_closed_shift_eligible_v1(t,b,a,s,h) then raise exception 'RW_TRIAL_CLOSED_EXPIRED';end if;
 if has_function_privilege('service_role','app.rw_mobile_trial_closed_shift_eligible_v1(uuid,uuid,uuid,uuid,uuid)','execute') or has_function_privilege('anon','app.rw_mobile_trial_closed_shift_eligible_v1(uuid,uuid,uuid,uuid,uuid)','execute') or has_function_privilege('authenticated','app.rw_mobile_trial_closed_shift_eligible_v1(uuid,uuid,uuid,uuid,uuid)','execute') then raise exception 'RW_TRIAL_CLOSED_ACL';end if;
 raise notice 'RW_TRIAL_BOUNDARY_PASS % negative variants plus positive, scope and ACL',cnt;
end $test$;
rollback;
do $verify$ begin
 if to_regprocedure('app.rw_mobile_trial_new_sale_eligible_v1(uuid,uuid,uuid,uuid)') is not null or to_regclass('public.tenant_subscription_contracts') is not null then raise exception 'RW_TRIAL_ROLLBACK_FAILED';end if;
end $verify$;
