-- Two independent CUSTOM RW subscriptions, including colliding warehouse/SKU/request identifiers.
-- Disposable DB only; rollback keeps the original concurrency/GL fixtures unchanged.
\set ON_ERROR_STOP on
do $$ begin if current_database() <> 'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if; end $$;
begin;
insert into public.tenant_subscription_contracts(tenant_id,package_id,status,ended_at,metadata)
values ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000021','trial',null,'{"sales_modes":{"retail_wholesale":true}}');
insert into public.users_profiles(id) values ('00000000-0000-0000-0000-000000000033');
insert into public.user_branch_roles values ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000033','owner');
insert into public.rw_warehouses(tenant_id,id,code,name) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000201','MULTI','Synthetic A'),
 ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000201','MULTI','Synthetic B');
insert into public.rw_warehouse_balances(tenant_id,warehouse_id,sku) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000201','SAME-SKU'),
 ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000201','SAME-SKU');
set local role service_role;
do $$
declare
 a uuid := '00000000-0000-0000-0000-000000000001';
 b uuid := '00000000-0000-0000-0000-000000000002';
 actor_a uuid := '00000000-0000-0000-0000-000000000031';
 actor_b uuid := '00000000-0000-0000-0000-000000000033';
 warehouse uuid := '00000000-0000-0000-0000-000000000201';
 request uuid := '00000000-0000-0000-0000-000000000202';
 result_a jsonb; result_b jsonb;
begin
 result_a := public.rw_inbound_candidate(a,warehouse,actor_a,request,'SAME-SKU',5,501,'PO-1');
 result_b := public.rw_inbound_candidate(b,warehouse,actor_b,request,'SAME-SKU',7,907,'PO-1');
 if result_a = result_b then raise exception 'TENANT_RESULT_COLLISION'; end if;
 if public.rw_inbound_candidate(a,warehouse,actor_a,request,'SAME-SKU',5,501,'PO-1') is distinct from result_a
 or public.rw_inbound_candidate(b,warehouse,actor_b,request,'SAME-SKU',7,907,'PO-1') is distinct from result_b
 then raise exception 'TENANT_IDEMPOTENCY'; end if;
 begin
  perform public.rw_inbound_candidate(b,warehouse,actor_a,request,'SAME-SKU',7,907,'PO-1');
  raise exception 'EXPECTED_CROSS_TENANT_DENIAL';
 exception when others then if sqlerrm <> 'FORBIDDEN_WAREHOUSE' then raise; end if; end;
 if (select count(*) from public.rw_warehouse_commands where request_id=request and tenant_id in (a,b)) <> 2
 then raise exception 'TENANT_COMMAND_COLLISION'; end if;
 if (select quantity=5 and carrying_minor=501 from public.rw_warehouse_balances where tenant_id=a and warehouse_id=warehouse and sku='SAME-SKU') is distinct from true
 or (select quantity=7 and carrying_minor=907 from public.rw_warehouse_balances where tenant_id=b and warehouse_id=warehouse and sku='SAME-SKU') is distinct from true
 then raise exception 'TENANT_BALANCE_COLLISION'; end if;
 if (select count(*) from public.rw_warehouse_ledger where request_id=request and tenant_id in (a,b)) <> 2
 then raise exception 'TENANT_LEDGER_COLLISION'; end if;
end $$;
reset role;
update public.tenant_subscription_contracts set status='cancelled' where tenant_id='00000000-0000-0000-0000-000000000002';
set local role service_role;
do $$ begin
 begin
  perform public.rw_inbound_candidate('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000033','00000000-0000-0000-0000-000000000203','SAME-SKU',1,100,'PO-2');
  raise exception 'EXPECTED_EXPIRED_CONTRACT_DENIAL';
 exception when others then if sqlerrm <> 'RW_REQUIRED' then raise; end if; end;
end $$;
rollback;
select 'MULTI-TENANT RW ISOLATION PASSED';
