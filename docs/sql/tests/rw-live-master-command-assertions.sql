\set ON_ERROR_STOP on
begin;
do $guard$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $guard$;
\ir ../rw-live-master-command-candidate.sql
\ir ../rw-live-purchasing-command-candidate.sql
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';w uuid:='00000000-0000-0000-0000-000000000951';r jsonb;
begin
 r:=public.rw_live_warehouse_summary_v1(t,b,a);
 if r->>'enrolled'<>'false' or r->'warehouses'<>'null'::jsonb then raise exception 'RW_READINESS_LEAK';end if;
 begin perform public.rw_live_master_command_v1(t,b,a,'create_warehouse',w,'MAIN','Test Warehouse');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_MASTER_NOT_ENABLED' then raise;end if;end;
 if has_function_privilege('authenticated','public.rw_live_master_command_v1(uuid,uuid,uuid,text,uuid,text,text)','EXECUTE') or has_column_privilege('service_role','public.rw_warehouse_balances','quantity','INSERT') or has_column_privilege('service_role','public.rw_warehouse_balances','carrying_minor','INSERT') then raise exception 'RW_MASTER_GRANT_INVALID';end if;
end $test$;
reset role;
insert into public.rw_live_branch_release(tenant_id,branch_id,stage,approved_by,approval_ref,master_data_enabled) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','readiness','00000000-0000-0000-0000-000000000032','SYNTHETIC review',true);
insert into public.rw_warehouses(tenant_id,id,code,name) values('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000952','OTHER','Other tenant');
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';w uuid:='00000000-0000-0000-0000-000000000951';r jsonb;
begin
 perform public.rw_live_master_command_v1(t,b,a,'create_warehouse',w,'MAIN','Test Warehouse');
 perform public.rw_live_master_command_v1(t,b,a,'create_warehouse',w,'MAIN','Test Warehouse');
 perform public.rw_live_master_command_v1(t,b,a,'register_sku',w,'A',null);
 perform public.rw_live_master_command_v1(t,b,a,'register_sku',w,'A',null);
 perform public.rw_live_master_command_v1(t,b,a,'create_supplier','00000000-0000-0000-0000-000000000953','S1','Test supplier');
 begin perform public.rw_live_master_command_v1(t,b,a,'register_sku','00000000-0000-0000-0000-000000000952','A',null);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_WAREHOUSE_NOT_FOUND' then raise;end if;end;
 begin perform public.rw_live_master_command_v1(t,b,a,'register_sku',w,'UNKNOWN',null);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_SKU_NOT_VERIFIED' then raise;end if;end;
 r:=public.rw_live_warehouse_summary_v1(t,b,a);
 if jsonb_array_length(r->'warehouses')<>1 or r->'warehouses'->0->>'sku_count'<>'1' or r->'warehouses'->0->>'carrying_minor'<>'0' or r->>'transactions_enabled'<>'false' then raise exception 'RW_SUMMARY_MISMATCH';end if;
 if (select quantity from public.rw_warehouse_balances where tenant_id=t and warehouse_id=w and sku='A')<>0 or exists(select 1 from public.rw_warehouse_ledger) then raise exception 'RW_MASTER_STOCK_CHANGED';end if;
end $test$;
-- Master permission alone cannot create a purchase.
do $test$
begin
 begin perform public.rw_live_create_po_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000954','PO-TEST','00000000-0000-0000-0000-000000000953','00000000-0000-0000-0000-000000000951','[{"sku":"A","quantity":2,"unit_net_minor":125}]');
 raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_PURCHASING_NOT_ENABLED' then raise;end if;end;
end $test$;
reset role;
update public.rw_live_branch_release set purchasing_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001';
insert into public.users_profiles(id) values('00000000-0000-0000-0000-000000000955');
insert into public.user_branch_roles(tenant_id,branch_id,user_id,role) values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000955','manager');
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';m uuid:='00000000-0000-0000-0000-000000000955';w uuid:='00000000-0000-0000-0000-000000000951';s uuid:='00000000-0000-0000-0000-000000000953';p uuid:='00000000-0000-0000-0000-000000000954';lines jsonb:='[{"sku":"A","quantity":2,"unit_net_minor":125}]';
begin
 if public.rw_live_create_po_v1(t,b,m,p,'PO-TEST',s,w,lines)<>p then raise exception 'RW_PO_CREATE';end if;
 if public.rw_live_create_po_v1(t,b,m,p,'PO-TEST',s,w,lines)<>p then raise exception 'RW_PO_REPLAY';end if;
 begin perform public.rw_live_create_po_v1(t,b,m,p,'PO-TEST',s,w,'[{"sku":"A","quantity":3,"unit_net_minor":125}]');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'REQUEST_CONFLICT' then raise;end if;end;
 begin perform public.rw_live_approve_po_v1(t,b,m,p);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;
 if public.rw_live_approve_po_v1(t,b,a,p)<>p or public.rw_live_approve_po_v1(t,b,a,p)<>p then raise exception 'RW_PO_APPROVAL';end if;
 if (select count(*) from public.rw_verified_purchase_lines where tenant_id=t and source_document='rw-po:'||p::text and ordered_quantity=2 and net_cost_minor=250 and received_quantity=0)<>1 then raise exception 'RW_PO_SNAPSHOT_MISMATCH';end if;
 if (select quantity from public.rw_warehouse_balances where tenant_id=t and warehouse_id=w and sku='A')<>0 or exists(select 1 from public.rw_warehouse_ledger) or exists(select 1 from public.rw_purchase_receipt_events) then raise exception 'RW_PO_STOCK_CHANGED';end if;
 if has_function_privilege('authenticated','public.rw_live_create_po_v1(uuid,uuid,uuid,uuid,text,uuid,uuid,jsonb)','EXECUTE') then raise exception 'RW_BROWSER_PO_GRANTED';end if;
end $test$;
rollback;
select 'RW LIVE WAREHOUSE SUMMARY, MASTER AND PO COMMANDS PASSED';
