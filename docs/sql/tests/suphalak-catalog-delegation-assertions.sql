\set ON_ERROR_STOP on
begin;
do $$begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end$$;
-- Synthetic business records only; exact tenant constant exercises scoped feature.
insert into tenants(id) values ('5abc8248-7218-43fa-8e93-a3c64b74b81e');
insert into branches(id,tenant_id,is_active) values
('00000000-0000-4000-8000-000000000011','5abc8248-7218-43fa-8e93-a3c64b74b81e',true),
('00000000-0000-4000-8000-000000000012','5abc8248-7218-43fa-8e93-a3c64b74b81e',true),
('00000000-0000-4000-8000-000000000013','5abc8248-7218-43fa-8e93-a3c64b74b81e',false),
('00000000-0000-4000-8000-000000000014','00000000-0000-0000-0000-000000000001',true);
insert into users_profiles(id) values ('00000000-0000-4000-8000-000000000031'),('00000000-0000-4000-8000-000000000032'),('00000000-0000-4000-8000-000000000033');
insert into tenant_subscription_contracts(tenant_id,package_id,status,ended_at,metadata) values('5abc8248-7218-43fa-8e93-a3c64b74b81e','00000000-0000-0000-0000-000000000021','active',null,'{"sales_modes":{"retail_wholesale":true}}');
insert into user_branch_roles values
('5abc8248-7218-43fa-8e93-a3c64b74b81e','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000031','manager'),
('5abc8248-7218-43fa-8e93-a3c64b74b81e','00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000032','owner'),
('5abc8248-7218-43fa-8e93-a3c64b74b81e','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000033','staff');
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref,catalog_enabled,branch_stock_adjustment_enabled)
values('5abc8248-7218-43fa-8e93-a3c64b74b81e','00000000-0000-4000-8000-000000000011','readiness','00000000-0000-4000-8000-000000000031','synthetic test',true,true),
('5abc8248-7218-43fa-8e93-a3c64b74b81e','00000000-0000-4000-8000-000000000012','readiness','00000000-0000-4000-8000-000000000032','synthetic test',true,false);
do $$declare sig text;begin
 foreach sig in array array['public.rw_catalog_actor_v1(uuid,uuid,uuid)','public.rw_catalog_delegate_branches_v1(uuid,uuid,uuid)'] loop
 if has_function_privilege('anon',sig,'EXECUTE') or has_function_privilege('authenticated',sig,'EXECUTE') or not has_function_privilege('service_role',sig,'EXECUTE') then raise exception 'RPC_ACL';end if;
 end loop;
end$$;
set local role service_role;
do $test$
declare t uuid:='5abc8248-7218-43fa-8e93-a3c64b74b81e';b1 uuid:='00000000-0000-4000-8000-000000000011';b2 uuid:='00000000-0000-4000-8000-000000000012';a uuid:='00000000-0000-4000-8000-000000000031';o uuid:='00000000-0000-4000-8000-000000000032';s uuid:='00000000-0000-4000-8000-000000000033';p uuid; r uuid:=gen_random_uuid();
begin
 if public.rw_catalog_delegate_branches_v1(t,b1,a)<>array[b1,b2] then raise exception 'BRANCH_DELEGATION_LIST';end if;
 if public.rw_catalog_delegate_branches_v1(t,b2,o)<>array[b1,b2] then raise exception 'OWNER_BRANCH_DELEGATION';end if;
 begin perform public.rw_catalog_actor_v1(t,b2,s);raise exception 'EXPECTED_DENY';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_catalog_actor_v1(t,'00000000-0000-4000-8000-000000000013',a);raise exception 'EXPECTED_DENY';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_catalog_actor_v1(t,'00000000-0000-4000-8000-000000000014',a);raise exception 'EXPECTED_DENY';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 begin perform public.rw_catalog_actor_v1('00000000-0000-0000-0000-000000000001','00000000-0000-4000-8000-000000000014','00000000-0000-0000-0000-000000000031');raise exception 'EXPECTED_DENY';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 -- Generic role check remains exact branch, preserving sales/PIN/warehouse.
 begin perform public.rw_require_live_actor_v1(t,b2,a,false);raise exception 'EXPECTED_DENY';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 p:=(public.rw_catalog_save_with_unit_v1(t,b2,a,null,null,'SYNTH001','Synthetic cookware','ของใช้',10,null,null,null,false,'ชิ้น')->>'id')::uuid;
 if not exists(select 1 from public.products where id=p and tenant_id=t and branch_id=b2 and sell_unit='ชิ้น' and price=10) or exists(select 1 from public.products where tenant_id=t and branch_id=b1 and sku='SYNTH001') then raise exception 'TARGET_PRODUCT_ISOLATION';end if;
 begin perform public.rw_live_branch_stock_adjust_v1(t,b2,p,a,r,a,'opening_balance',105,10,'SESSION_AUTHORIZED_OPENING_BALANCE','system-request:'||r::text);raise exception 'EXPECTED_DENY';exception when others then if sqlerrm<>'RW_BRANCH_STOCK_NOT_ENABLED' then raise;end if;end;
 -- Save test product ID in transaction-local state for the second phase only.
 perform set_config('test.catalog.product',p::text,true);
end $test$;
reset role;
update public.rw_live_branch_release set branch_stock_adjustment_enabled=true where tenant_id='5abc8248-7218-43fa-8e93-a3c64b74b81e' and branch_id='00000000-0000-4000-8000-000000000012';
set local role service_role;
do $test$
declare t uuid:='5abc8248-7218-43fa-8e93-a3c64b74b81e';b1 uuid:='00000000-0000-4000-8000-000000000011';b2 uuid:='00000000-0000-4000-8000-000000000012';a uuid:='00000000-0000-4000-8000-000000000031';p uuid:=current_setting('test.catalog.product')::uuid;r uuid:=gen_random_uuid();result jsonb;
begin
 begin perform public.rw_live_branch_stock_adjust_v1(t,b2,p,a,r,a,'opening_balance',105,10,'ordinary PIN action','manual');raise exception 'EXPECTED_DENY';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 result:=public.rw_live_branch_stock_adjust_v1(t,b2,p,a,r,a,'opening_balance',105,10,'SESSION_AUTHORIZED_OPENING_BALANCE','system-request:'||r::text);
 if not exists(select 1 from public.ingredients i join public.recipes x on x.ingredient_id=i.id where x.product_id=p and i.tenant_id=t and i.branch_id=b2 and i.quantity_on_hand=105 and i.avg_unit_cost=10) then raise exception 'TARGET_STOCK_ISOLATION';end if;
 if not exists(select 1 from public.manager_pin_approvals where tenant_id=t and branch_id=b2 and requested_by=a and approved_by=a and consumed_at is not null and action='stock_adjustment') then raise exception 'AUDIT_APPROVAL';end if;
 result:=public.rw_live_branch_stock_adjust_v1(t,b2,p,a,r,a,'opening_balance',105,10,'SESSION_AUTHORIZED_OPENING_BALANCE','system-request:'||r::text);
 if result->>'duplicate_request'<>'true' or (select count(*) from public.stock_movements where tenant_id=t and branch_id=b2)<>1 then raise exception 'REPLAY_STOCK';end if;
 if exists(select 1 from public.stock_movements where tenant_id=t and branch_id=b1) then raise exception 'SOURCE_STOCK_MODIFIED';end if;
 -- An ordinary direct approval, even with valid actor in another branch, must fail.
 begin
 insert into public.manager_pin_approvals(id,tenant_id,branch_id,requested_by,approved_by,action,target_table,target_id,note,expires_at)
 values(gen_random_uuid(),t,b2,a,a,'stock_adjustment','stock_movements',gen_random_uuid(),'unbound',clock_timestamp()+interval '5 minutes');
 raise exception 'EXPECTED_DENY';
 exception when others then if sqlerrm<>'Approver is not authorized for this action in the same branch.' then raise;end if;end;
end $test$;
reset role;
rollback;
select 'SUPHALAK_CATALOG_DELEGATION_SYNTHETIC_PASS';
