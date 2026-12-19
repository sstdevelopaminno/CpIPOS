\set ON_ERROR_STOP on
begin;
\if :{?rw_commit_clone}
-- Docker port forwarding changes the server-side address; the runner checks the
-- client destination and labels only a newly created disposable database.
select coalesce(:'HOST' = '127.0.0.1', false) as rw_local_client_host \gset
\if :rw_local_client_host
do $guard$ begin
 if current_database()<>'rw_cash_auth_test'
 or inet_server_addr() is null
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1'
 then raise exception 'DISPOSABLE_CASH_CLONE_REQUIRED';end if;
end $guard$;
\else
do $guard$ begin raise exception 'DISPOSABLE_CASH_CLONE_REQUIRED';end $guard$;
\endif
\else
do $guard$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $guard$;
\endif
alter table public.shifts add column device_code text;
create table public.branch_devices(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,device_code text not null,status text not null,is_active boolean not null,is_locked boolean not null);
create table public.pos_sessions(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,user_id uuid not null,role text not null,device_id uuid,device_code text,shift_id uuid,status text not null,expires_at timestamptz not null,revoked_at timestamptz);
create table public.pos_user_device_scopes(tenant_id uuid not null,branch_id uuid not null,user_id uuid not null,scope_mode text not null,device_id uuid);
create table public.tenant_subscription_runtime(tenant_id uuid primary key,access_locked boolean not null,expires_at timestamptz,lock_reason text);
grant select on public.branch_devices,public.pos_sessions,public.pos_user_device_scopes,public.tenant_subscription_runtime to service_role;
insert into public.branch_devices values('00000000-0000-0000-0000-000000000990','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','FIXTURE-POS','active',true,false);
insert into public.shifts(id,tenant_id,branch_id,status,device_code) values('00000000-0000-0000-0000-000000000991','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open','FIXTURE-POS');
insert into public.pos_sessions values('00000000-0000-0000-0000-000000000992','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','owner','00000000-0000-0000-0000-000000000990','FIXTURE-POS','00000000-0000-0000-0000-000000000991','active',now()+interval '1 hour',null);
insert into public.pos_user_device_scopes values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','single_device','00000000-0000-0000-0000-000000000990');
insert into public.tenant_subscription_runtime values('00000000-0000-0000-0000-000000000001',false,now()+interval '1 hour',null);
-- Ensure registry fixture starts unenrolled without touching any live record.
delete from public.rw_live_branch_release where tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011';


alter table public.tenant_subscription_runtime add column lifecycle_status text not null default 'active';
create table public.tenant_data_lifecycle(tenant_id uuid primary key,data_home text not null,desired_data_home text not null,lifecycle_status text not null,migration_status text not null,access_locked boolean not null,lock_reason text);
insert into public.tenant_data_lifecycle values('00000000-0000-0000-0000-000000000001','primary','primary','active','idle',false,null);
alter table public.orders add column pos_session_id uuid,add column device_code text,add column cashier_user_id uuid,add column cash_received numeric,add column change_amount numeric;
alter table public.payments add column pos_session_id uuid,add column shift_id uuid;
alter table public.tenants add column display_name text,add column name text,add column company_address text;
alter table public.branches add column name text;
alter table public.products add column if not exists name text;
create table public.tenant_tax_settings(id uuid primary key,tenant_id uuid not null,branch_id uuid not null,is_enabled boolean not null,calculation_base text not null,updated_at timestamptz not null);
\ir ../../../supabase/migrations/20261203160836_rw_checkout_foundation_dormant.sql
\ir ../../../supabase/migrations/20261203162532_rw_checkout_cash_rpc_dormant.sql
do $$ begin
 if has_function_privilege('service_role','public.rw_checkout_cash_v1(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint,text,uuid,text)','execute') then raise exception 'RW_CASH_ACL';end if;
 begin perform public.rw_checkout_cash_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000992','00000000-0000-0000-0000-0000000009c1','[{}]',3150,3500,'wholesale','00000000-0000-0000-0000-0000000009a1','2026-12-03T06:00:00Z');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_CHECKOUT_NOT_RELEASED' then raise;end if;end;
end $$;
-- Only the disposable owner removes fences, within rollback. No such SQL is
-- in the install payload or a release migration.
alter table public.rw_checkout_release drop constraint rw_checkout_install_empty_fence,drop constraint rw_checkout_foundation_dormant;
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000031','SYNTHETIC writer');
insert into public.rw_checkout_release(tenant_id,branch_id,checkout_enabled,payment_enabled,approval_ref,approved_by) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',true,true,'SYNTHETIC writer','00000000-0000-0000-0000-000000000031');
update public.tenants set display_name='Fixture Shop',name='Fixture Shop' where id='00000000-0000-0000-0000-000000000001';
update public.branches set name='Fixture Branch' where id='00000000-0000-0000-0000-000000000011';
update public.products set price=6.25,name='Fixture product',metadata='{"rw_carton_pieces":6,"rw_wholesale_price":5.25,"rw_wholesale_min_pieces":6}',updated_at='2026-12-03T06:00:00Z' where id='00000000-0000-0000-0000-000000000041';
update public.ingredients set quantity_on_hand=18,avg_unit_cost=2 where id='00000000-0000-0000-0000-000000000051';
insert into public.tenant_tax_settings values('00000000-0000-0000-0000-0000000009a1','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',false,'net_after_discount','2026-12-03T06:00:00Z');
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';s uuid:='00000000-0000-0000-0000-000000000992';req uuid:='00000000-0000-0000-0000-0000000009c1';tax uuid:='00000000-0000-0000-0000-0000000009a1';rev text:='2026-12-03T06:00:00Z';lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","unit":"carton","quantity":1,"revision":"2026-12-03T06:00:00Z"}]';x jsonb;y jsonb;oid uuid;
begin
 begin perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3151,3500,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_QUOTE_CONFLICT' then raise;end if;end;
 begin
 update public.tenant_data_lifecycle set data_home='trial' where tenant_id=t;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_DATA_HOME_DENIED' then raise;end if;end;
 begin update public.pos_sessions set revoked_at=clock_timestamp() where id=s;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_SESSION_DENIED' then raise;end if;end;
 begin update public.pos_sessions set expires_at=clock_timestamp()-interval '1 second' where id=s;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_SESSION_DENIED' then raise;end if;end;
 begin update public.user_branch_roles set role='manager' where tenant_id=t and branch_id=b and user_id=a;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_ROLE_DENIED' then raise;end if;end;
 begin update public.branch_devices set is_locked=true where id='00000000-0000-0000-0000-000000000990';
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_DEVICE_DENIED' then raise;end if;end;
 begin update public.pos_user_device_scopes set device_id='00000000-0000-0000-0000-000000000999' where tenant_id=t and branch_id=b and user_id=a;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_DEVICE_SCOPE_DENIED' then raise;end if;end;
 begin update public.shifts set status='closed' where id='00000000-0000-0000-0000-000000000991';
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_SHIFT_DENIED' then raise;end if;end;
 begin update public.tenant_subscription_runtime set expires_at=clock_timestamp()-interval '1 second' where tenant_id=t;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_SUBSCRIPTION_DENIED' then raise;end if;end;
 begin update public.tenant_subscription_contracts set status='trial' where tenant_id=t;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_CONTRACT_DENIED' then raise;end if;end;
 begin update public.tenant_tax_settings set is_enabled=true where id=tax;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_TAX_POLICY_DENIED' then raise;end if;end;
 if exists(select 1 from public.rw_checkout_quotes where request_id=req) or exists(select 1 from app.rw_cash_price_permits_v1) or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>18 then raise exception 'RW_AUTH_DENIAL_SIDE_EFFECT';end if;
 x:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);
 y:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);oid:=(x->>'orderId')::uuid;
 if not(x @> '{"paidMinor":3150,"changeMinor":350,"duplicate":false}') or not(y @> '{"duplicate":true}') or x->>'orderId' is distinct from y->>'orderId' or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>12 or (select count(*) from public.payments where order_id=oid)<>1 or exists(select 1 from app.rw_cash_price_permits_v1) then raise exception 'RW_LIVE_CASH_REGRESSION';end if;
 begin perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3600,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_REPLAY_CONFLICT' then raise;end if;end;
 begin update public.rw_checkout_tenders set tender_hash=repeat('0',64) where tenant_id=t and branch_id=b and request_id=req;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_REPLAY_RECONCILIATION' then raise;end if;end;
 begin update public.rw_checkout_document_identity set identity_hash=repeat('0',64) where tenant_id=t and branch_id=b and request_id=req;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,3150,3500,'wholesale',tax,rev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_REPLAY_RECONCILIATION' then raise;end if;end;
 -- Reserved namespace cannot be used via legacy canonical call without a permit.
 begin perform public.create_pos_order_tx(t,b,'00000000-0000-0000-0000-000000000991',a,'takeaway','pos',null,null,null,null,31.5,0,0,p_items=>'[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":6,"unit_price":5.25}]',p_request_id=>'rw-live:spoof');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_PRICE_PERMIT_REQUIRED' then raise;end if;end;
end $test$;
\if :{?rw_commit_clone}
\else
\ir rw-mobile-canonical-checkout-assertions.sql
\ir rw-native-tier-checkout-assertions.sql
\ir rw-cash-intent-reconciliation-fence-assertions.sql
\endif
\if :{?rw_commit_clone}
-- This flag is accepted ONLY in the disposable cloned database above.
commit;
\else
rollback;
\endif
select 'RW SCOPED CASH RPC INSTALL / DORMANT FENCE / CASH REPLAY PASSED';
select 'RW ACTUAL CASH RPC AUTHORIZATION / DENIAL / SNAPSHOT REPLAY PASSED';
