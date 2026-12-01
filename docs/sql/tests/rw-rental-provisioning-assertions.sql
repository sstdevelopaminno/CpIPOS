\set ON_ERROR_STOP on
begin;
do $$begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
alter table public.users_profiles add column archived_at timestamptz,add column platform_role text;
alter table public.products add column category text not null default 'synthetic',add column name text not null default 'synthetic',add column price numeric not null default 0,add column sell_unit text not null default 'unit',add column metadata jsonb not null default '{}'::jsonb,add column updated_at timestamptz not null default now(),add unique(tenant_id,branch_id,sku);
alter table public.ingredients add column reorder_level numeric not null default 0,add unique(tenant_id,branch_id,name);
create table public.product_categories(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null,name text not null,created_by uuid,unique(tenant_id,branch_id,name));
create table public.orders(id uuid primary key default gen_random_uuid(),tenant_id uuid not null,branch_id uuid not null);
create table public.tenant_data_lifecycle(tenant_id uuid primary key,lifecycle_status text not null,access_locked boolean not null);
create table public.tenant_subscription_runtime(tenant_id uuid primary key,lifecycle_status text not null,access_locked boolean not null,expires_at timestamptz,lock_reason text);
create table public.audit_logs(id uuid primary key default gen_random_uuid(),tenant_id uuid,branch_id uuid,actor_user_id uuid,actor_role text not null,action text not null,target_table text not null,target_id uuid,metadata jsonb,user_id uuid,role text,module text,entity_type text,entity_id text,after_data jsonb);
grant select on public.tenant_data_lifecycle,public.tenant_subscription_runtime to service_role;
grant select,insert on public.product_categories,public.recipes to service_role;
grant insert on public.products,public.ingredients to service_role;
alter table public.rw_live_branch_release add column master_data_enabled boolean not null default false,add column purchasing_enabled boolean not null default false,add column goods_receipt_enabled boolean not null default false,add column transfer_draft_enabled boolean not null default false;
\ir ../rw-catalog-save-candidate.sql
\ir ../rw-catalog-rental-lifecycle-candidate.sql
\ir ../rw-it-rental-provisioning-candidate.sql
\ir ../../../scripts/sql/rw-catalog-rental-enroll-core.sql
insert into public.tenants(id) values('00000000-0000-0000-0000-000000000003');
insert into public.branches(id,tenant_id) values('00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000003');
insert into public.users_profiles(id,platform_role) values ('00000000-0000-0000-0000-000000000033','user'),('00000000-0000-0000-0000-000000000034','user'),('00000000-0000-0000-0000-000000000035','it_admin');
insert into public.user_branch_roles values ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000033','owner'),('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000034','owner');
insert into public.tenant_subscription_contracts(tenant_id,package_id,status,metadata) values ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000021','trial','{"sales_modes":{"retail_wholesale":true}}'),('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000021','active','{"sales_modes":{"retail_wholesale":true}}');
insert into public.tenant_data_lifecycle values ('00000000-0000-0000-0000-000000000001','active',false),('00000000-0000-0000-0000-000000000002','trial',false),('00000000-0000-0000-0000-000000000003','active',true);
insert into public.tenant_subscription_runtime values
 ('00000000-0000-0000-0000-000000000001','active',false,now()+interval '1 month',null),
 ('00000000-0000-0000-0000-000000000002','trial',false,now()+interval '1 month',null),
 ('00000000-0000-0000-0000-000000000003','active',false,now()+interval '1 month',null);
-- Additional empty tenant used exclusively to exercise the real IT portal RPC.
insert into public.tenants(id) values('00000000-0000-0000-0000-000000000004');
insert into public.branches(id,tenant_id) values('00000000-0000-0000-0000-000000000014','00000000-0000-0000-0000-000000000004');
insert into public.users_profiles(id,platform_role) values('00000000-0000-0000-0000-000000000036','tenant_user'),('00000000-0000-0000-0000-000000000037','it_admin'),('00000000-0000-0000-0000-000000000038','it_support');
insert into public.user_branch_roles values('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000014','00000000-0000-0000-0000-000000000036','owner');
insert into public.tenant_subscription_contracts(tenant_id,package_id,status,metadata) values('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000021','active','{"sales_modes":{"retail_wholesale":true}}');
insert into public.tenant_data_lifecycle values('00000000-0000-0000-0000-000000000004','active',false);
insert into public.tenant_subscription_runtime values('00000000-0000-0000-0000-000000000004','active',false,now()+interval '1 month',null);
do $$begin
 if has_function_privilege('authenticated','public.rw_it_approve_catalog_v1(uuid,uuid,uuid,text)','EXECUTE') or has_function_privilege('anon','public.rw_it_approve_catalog_v1(uuid,uuid,uuid,text)','EXECUTE') or has_schema_privilege('authenticated','rw_it_private','USAGE') or has_table_privilege('service_role','public.rw_live_branch_release','INSERT') then raise exception 'RW_IT_RPC_GRANT_LEAK';end if;
end$$;
set local role service_role;
do $it$
declare t uuid:='00000000-0000-0000-0000-000000000004';b uuid:='00000000-0000-0000-0000-000000000014';a uuid:='00000000-0000-0000-0000-000000000037';o uuid:='00000000-0000-0000-0000-000000000036';result jsonb;
begin
 begin perform public.rw_it_approve_catalog_v1(t,b,o,'synthetic approval IT 01');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_IT_APPROVER_REQUIRED' then raise;end if;end;
 begin perform public.rw_it_approve_catalog_v1(t,b,'00000000-0000-0000-0000-000000000038','synthetic support approval');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_IT_APPROVER_REQUIRED' then raise;end if;end;
 result:=public.rw_it_approve_catalog_v1(t,b,a,'synthetic approval IT 02');
 if result->>'catalog_enabled'<>'true' or result->>'branch_id'<>b::text then raise exception 'RW_IT_RPC_RESULT';end if;
 begin perform public.rw_it_approve_catalog_v1(t,b,a,'synthetic approval IT 03');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_EXISTING_RELEASE_REVIEW_REQUIRED' then raise;end if;end;
end $it$;
reset role;
do $$begin
 if (select count(*) from public.audit_logs where action='rw_catalog_rental_approved' and actor_user_id='00000000-0000-0000-0000-000000000037' and tenant_id='00000000-0000-0000-0000-000000000004')<>1 then raise exception 'RW_IT_AUDIT_MISMATCH';end if;
end$$;
do $test$
declare t1 uuid:='00000000-0000-0000-0000-000000000001'; t2 uuid:='00000000-0000-0000-0000-000000000002';t3 uuid:='00000000-0000-0000-0000-000000000003';b1 uuid:='00000000-0000-0000-0000-000000000011';b2 uuid:='00000000-0000-0000-0000-000000000012';b3 uuid:='00000000-0000-0000-0000-000000000013';o2 uuid:='00000000-0000-0000-0000-000000000033';it uuid:='00000000-0000-0000-0000-000000000035';
begin
 if has_function_privilege('service_role','pg_temp.rw_catalog_rental_enroll(uuid,uuid,uuid,text)','EXECUTE') or has_function_privilege('authenticated','pg_temp.rw_catalog_rental_enroll(uuid,uuid,uuid,text)','EXECUTE') then raise exception 'RW_ADMIN_GRANT_LEAK';end if;
 begin perform pg_temp.rw_catalog_rental_enroll(t2,b2,o2,'synthetic approval 01');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_IT_APPROVER_REQUIRED' then raise;end if;end;
 begin perform pg_temp.rw_catalog_rental_enroll(t2,b2,it,'short');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_APPROVAL_REFERENCE_REQUIRED' then raise;end if;end;
 begin perform pg_temp.rw_catalog_rental_enroll(t3,b3,it,'synthetic approval 02');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIFECYCLE_NOT_ELIGIBLE' then raise;end if;end;
 begin perform pg_temp.rw_catalog_rental_enroll(t1,b1,it,'synthetic approval 03');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_EXISTING_DATA_REVIEW_REQUIRED' then raise;end if;end;
 begin perform pg_temp.rw_catalog_rental_enroll(t2,b3,it,'synthetic approval 04');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_OWNER_REQUIRED' then raise;end if;end;
 perform pg_temp.rw_catalog_rental_enroll(t2,b2,it,'synthetic approval 05');
 begin perform pg_temp.rw_catalog_rental_enroll(t2,b2,it,'synthetic approval 06');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_EXISTING_RELEASE_REVIEW_REQUIRED' then raise;end if;end;
 update public.tenant_data_lifecycle set access_locked=false where tenant_id=t3;
 update public.tenant_subscription_contracts set metadata='{"sales_modes":{"retail_wholesale":true,"dine_in":true}}' where tenant_id=t3;
 begin perform pg_temp.rw_catalog_rental_enroll(t3,b3,it,'synthetic approval 07');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_THB_REQUIRED' then raise;end if;end;
 update public.tenant_subscription_contracts set metadata='{"sales_modes":{"retail_wholesale":true}}' where tenant_id=t3;
 perform pg_temp.rw_catalog_rental_enroll(t3,b3,it,'synthetic approval 08');
 if (select count(*) from public.rw_live_branch_release where catalog_enabled and stage='readiness')<>3 or exists(select 1 from public.rw_live_branch_release where master_data_enabled or purchasing_enabled or goods_receipt_enabled or transfer_draft_enabled) then raise exception 'RW_RENTAL_FLAGS';end if;
end $test$;
set local role service_role;
do $test$
declare t2 uuid:='00000000-0000-0000-0000-000000000002';t3 uuid:='00000000-0000-0000-0000-000000000003';b2 uuid:='00000000-0000-0000-0000-000000000012';b3 uuid:='00000000-0000-0000-0000-000000000013';o2 uuid:='00000000-0000-0000-0000-000000000033';o3 uuid:='00000000-0000-0000-0000-000000000034';p2 uuid;p3 uuid;
begin
 p2:=(public.rw_catalog_save_v1(t2,b2,o2,null,null,'000123','Shared SKU','Catalog',10,null,null,null,false)->>'id')::uuid;
 p3:=(public.rw_catalog_save_v1(t3,b3,o3,null,null,'000123','Shared SKU','Catalog',20,null,null,null,false)->>'id')::uuid;
 if p2=p3 or not exists(select 1 from public.products where id=p2 and tenant_id=t2 and branch_id=b2 and price=10) or not exists(select 1 from public.products where id=p3 and tenant_id=t3 and branch_id=b3 and price=20) then raise exception 'RW_RENTAL_SKU_ISOLATION';end if;
 begin perform public.rw_catalog_save_v1(t3,b3,o2,null,null,'CROSS','Cross tenant','Catalog',10,null,null,null,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_catalog_save_v1(t2,b2,o2,p3,now(),'CROSS-EDIT','Cross edit','Catalog',10,null,null,null,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CATALOG_CONFLICT' then raise;end if;end;
end $test$;
reset role;
-- Paid grace must continue while the authoritative runtime and effective contract permit it.
update public.tenant_data_lifecycle set lifecycle_status='grace' where tenant_id='00000000-0000-0000-0000-000000000003';
update public.tenant_subscription_runtime set lifecycle_status='grace',expires_at=now()+interval '1 day' where tenant_id='00000000-0000-0000-0000-000000000003';
set local role service_role;
select public.rw_catalog_save_v1('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000034',null,null,'GRACE','Grace catalogue','Catalog',10,null,null,null,false);
reset role;
update public.tenant_subscription_runtime set expires_at=now()-interval '1 second' where tenant_id='00000000-0000-0000-0000-000000000003';
set local role service_role;
do $$begin
 begin perform public.rw_catalog_save_v1('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000034',null,null,'EXPIRED-GRACE','Expired grace','Catalog',10,null,null,null,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIFECYCLE_NOT_ELIGIBLE' then raise;end if;end;
end$$;
reset role;
update public.tenant_data_lifecycle set access_locked=true where tenant_id='00000000-0000-0000-0000-000000000002';
update public.tenant_data_lifecycle set lifecycle_status='expired' where tenant_id='00000000-0000-0000-0000-000000000003';
set local role service_role;
do $test$
begin
 begin perform public.rw_catalog_save_v1('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000033',null,null,'LOCKED','Locked','Catalog',10,null,null,null,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIFECYCLE_NOT_ELIGIBLE' then raise;end if;end;
 begin perform public.rw_catalog_save_v1('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000034',null,null,'EXPIRED','Expired','Catalog',10,null,null,null,false);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIFECYCLE_NOT_ELIGIBLE' then raise;end if;end;
end $test$;
reset role;
rollback;
select 'RW RENTAL MULTI TENANT AND LIFECYCLE REGRESSION PASSED';
