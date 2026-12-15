\set ON_ERROR_STOP on
begin;
do $guard$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $guard$;
\ir ../rw-live-master-command-candidate.sql
\ir ../rw-live-purchasing-command-candidate.sql
\ir ../rw-live-goods-receipt-candidate.sql
\ir ../rw-live-transfer-draft-candidate.sql
create schema app;
CREATE OR REPLACE FUNCTION app.enforce_stock_adjustment_approval()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app', 'extensions'
AS $function$
begin
  if new.movement_type = 'manual_adjustment' then
    if new.approval_id is null then
      raise exception 'Manual stock adjustment requires approval.';
    end if;

    if not exists (
      select 1
      from manager_pin_approvals a
      where a.id = new.approval_id
        and a.action = 'stock_adjustment'
        and a.target_table = 'stock_movements'
        and a.target_id = new.id
        and a.expires_at > now()
    ) then
      raise exception 'Stock adjustment approval is invalid or expired.';
    end if;
  end if;

  return new;
end;
$function$
;
create trigger trg_stock_adjustment_guard before insert on public.stock_movements for each row execute function app.enforce_stock_adjustment_approval();
\ir ../rw-live-transfer-movement-guard-candidate.sql
\ir ../rw-live-transfer-execution-candidate.sql
\ir ../rw-live-inventory-reconcile-candidate.sql
alter table public.products add column if not exists name text not null default 'Synthetic product';
\ir ../rw-live-warehouse-inventory-candidate.sql
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';w uuid:='00000000-0000-0000-0000-000000000951';r jsonb;
begin
 begin perform public.rw_live_warehouse_inventory_v1(t,b,a,0,'');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_NOT_ENROLLED' then raise;end if;end;
 if has_function_privilege('authenticated','public.rw_live_warehouse_inventory_v1(uuid,uuid,uuid,integer,text)','EXECUTE') or has_function_privilege('anon','public.rw_live_warehouse_inventory_v1(uuid,uuid,uuid,integer,text)','EXECUTE') then raise exception 'RW_INVENTORY_BROWSER_GRANTED';end if;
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
do $test$
declare l uuid;
begin
 select id into l from public.rw_purchase_order_lines where order_id='00000000-0000-0000-0000-000000000954';
 begin perform public.rw_live_receive_po_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000954',l,'00000000-0000-0000-0000-000000000956',1,'SYNTHETIC GR1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_GR_NOT_ENABLED' then raise;end if;end;
end $test$;
reset role;
update public.rw_live_branch_release set goods_receipt_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';p uuid:='00000000-0000-0000-0000-000000000954';w uuid:='00000000-0000-0000-0000-000000000951';req uuid:='00000000-0000-0000-0000-000000000956';req2 uuid:='00000000-0000-0000-0000-000000000957';l uuid;r jsonb;
begin
 select id into strict l from public.rw_purchase_order_lines where tenant_id=t and order_id=p;
 r:=public.rw_live_receive_po_v1(t,b,a,p,l,req,1,'SYNTHETIC GR1');
 if r->>'receipt_cost_minor'<>'125' or r->>'remaining_quantity'<>'1' or r->>'gl_posted'<>'false' then raise exception 'RW_GR_FIRST';end if;
 if public.rw_live_receive_po_v1(t,b,a,p,l,req,1,'SYNTHETIC GR1') is distinct from r then raise exception 'RW_GR_REPLAY';end if;
 begin perform public.rw_live_receive_po_v1(t,b,a,p,l,req2,1,'SYNTHETIC GR1');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_GR_EVIDENCE_REUSED' then raise;end if;end;
 begin perform public.rw_live_receive_po_v1(t,b,a,p,l,req2,2,'SYNTHETIC GR2');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'PURCHASE_OVER_RECEIPT' then raise;end if;end;
 r:=public.rw_live_receive_po_v1(t,b,a,p,l,req2,1,'SYNTHETIC GR2');
 if r->>'remaining_quantity'<>'0' or r->>'received_cost_minor'<>'250' or r->>'warehouse_quantity'<>'2' or r->>'warehouse_carrying_minor'<>'250' then raise exception 'RW_GR_FINAL';end if;
 if (select count(*) from public.rw_purchase_receipt_events where tenant_id=t)<>2 or (select sum(warehouse_delta) from public.rw_warehouse_ledger where tenant_id=t and warehouse_id=w)<>2 or (select sum(warehouse_value_delta) from public.rw_warehouse_ledger where tenant_id=t and warehouse_id=w)<>250 then raise exception 'RW_GR_LEDGER';end if;
 if has_function_privilege('authenticated','public.rw_live_receive_po_v1(uuid,uuid,uuid,uuid,uuid,uuid,bigint,text)','EXECUTE') then raise exception 'RW_GR_BROWSER_GRANTED';end if;
end $test$;
do $test$
begin
 begin perform public.rw_live_create_transfer_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000951','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000958','[{"sku":"A","quantity":1}]');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_TRANSFER_DRAFT_DISABLED' then raise;end if;end;
end $test$;
reset role;
update public.rw_live_branch_release set transfer_draft_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';w uuid:='00000000-0000-0000-0000-000000000951';req uuid:='00000000-0000-0000-0000-000000000958';r jsonb;lines jsonb:='[{"sku":"A","quantity":1}]';
begin
 r:=public.rw_live_create_transfer_v1(t,w,b,a,req,lines);
 if r->>'status'<>'draft' or public.rw_live_create_transfer_v1(t,w,b,a,req,lines) is distinct from r then raise exception 'RW_TRANSFER_DRAFT_REPLAY';end if;
 if (select count(*) from public.rw_warehouse_transfers where tenant_id=t and id=(r->>'transfer_id')::uuid and destination_branch_id=b and status='draft')<>1 then raise exception 'RW_TRANSFER_DRAFT_SCOPE';end if;
 begin perform public.rw_live_create_transfer_v1(t,w,b,a,req,'[{"sku":"A","quantity":2}]');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'REQUEST_CONFLICT' then raise;end if;end;
 if (select quantity from public.rw_warehouse_balances where tenant_id=t and warehouse_id=w and sku='A')<>2 or (select count(*) from public.rw_warehouse_ledger where tenant_id=t)<>2 then raise exception 'RW_DRAFT_STOCK_CHANGED';end if;
 if has_function_privilege('authenticated','public.rw_live_create_transfer_v1(uuid,uuid,uuid,uuid,uuid,jsonb)','EXECUTE') then raise exception 'RW_TRANSFER_BROWSER_GRANTED';end if;
end $test$;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';tr uuid;
begin
 select id into strict tr from public.rw_warehouse_transfers where tenant_id=t;
 begin perform public.rw_live_approve_transfer_v1(t,b,a,tr,'00000000-0000-0000-0000-000000000960');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_TRANSFER_EXECUTION_DISABLED' then raise;end if;end;
end $test$;
reset role;
update public.rw_live_branch_release set transfer_execution_enabled=true where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';m uuid:='00000000-0000-0000-0000-000000000955';w uuid:='00000000-0000-0000-0000-000000000951';tr uuid;self_tr uuid;ap uuid:='00000000-0000-0000-0000-000000000960';ds uuid:='00000000-0000-0000-0000-000000000961';rc uuid:='00000000-0000-0000-0000-000000000962';r jsonb; before_qty numeric; before_cost numeric; ing uuid;
begin
 select id into strict self_tr from public.rw_warehouse_transfers where tenant_id=t;
 begin perform public.rw_live_approve_transfer_v1(t,b,a,self_tr,ap);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'SEPARATE_APPROVER_REQUIRED' then raise;end if;end;
 tr:=(public.rw_live_create_transfer_v1(t,w,b,m,'00000000-0000-0000-0000-000000000959','[{"sku":"A","quantity":1}]')->>'transfer_id')::uuid;
 begin perform public.rw_live_dispatch_v1(t,b,tr,a,ds);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'APPROVAL_REQUIRED' then raise;end if;end;
 r:=public.rw_live_approve_transfer_v1(t,b,a,tr,ap);
 if r->>'status'<>'approved' or public.rw_live_approve_transfer_v1(t,b,a,tr,ap) is distinct from r then raise exception 'RW_TRANSFER_APPROVAL_REPLAY';end if;
 r:=public.rw_live_dispatch_v1(t,b,tr,a,ds);
 if r->>'status'<>'in_transit' or public.rw_live_dispatch_v1(t,b,tr,a,ds) is distinct from r then raise exception 'RW_DISPATCH_REPLAY';end if;
 if (select quantity from public.rw_warehouse_balances where tenant_id=t and warehouse_id=w and sku='A')<>1 then raise exception 'RW_DISPATCH_BALANCE';end if;
 r:=public.rw_live_warehouse_inventory_v1(t,b,a,0,'A');
 if r->>'warehouse_count'<>'1' or r->>'quantity'<>'1' or r->>'carrying_minor'<>'125' or r->>'transit_quantity'<>'1' or r->>'filtered_count'<>'1' or r->'rows'->0->>'sku'<>'A' or r->'rows'->0->>'transit_quantity'<>'1' then raise exception 'RW_INVENTORY_SNAPSHOT';end if;
 r:=public.rw_live_warehouse_inventory_v1(t,b,a,0,'NOT_FOUND');
 if r->>'quantity'<>'1' or r->>'filtered_count'<>'0' or jsonb_array_length(r->'rows')<>0 then raise exception 'RW_INVENTORY_SEARCH';end if;
 r:=public.rw_live_warehouse_inventory_v1(t,b,a,1,'');
 if jsonb_array_length(r->'rows')<>0 then raise exception 'RW_INVENTORY_PAGE';end if;
 begin perform public.rw_live_warehouse_inventory_v1(t,b,m,0,'');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise;end if;end;

 select destination_ingredient_id into strict ing from public.rw_warehouse_transfer_lines where tenant_id=t and transfer_id=tr;
 select quantity_on_hand,round(quantity_on_hand*avg_unit_cost*100) into before_qty,before_cost from public.ingredients where id=ing;
 r:=public.rw_live_branch_receive_v1(t,b,tr,m,rc,'A',1);
 if r->>'status'<>'received' or public.rw_live_branch_receive_v1(t,b,tr,m,rc,'A',1) is distinct from r then raise exception 'RW_RECEIVE_REPLAY';end if;
 if (select quantity_on_hand from public.ingredients where id=ing)<>before_qty+1 or (select round(quantity_on_hand*avg_unit_cost*100) from public.ingredients where id=ing)<>before_cost+125 then raise exception 'RW_RECEIVE_VALUE';end if;
 if (select sum(transit_delta) from public.rw_warehouse_ledger where tenant_id=t and transfer_id=tr)<>0 or (select sum(transit_value_delta) from public.rw_warehouse_ledger where tenant_id=t and transfer_id=tr)<>0 then raise exception 'RW_TRANSIT_RECONCILIATION';end if;
 if has_function_privilege('authenticated','public.rw_live_branch_receive_v1(uuid,uuid,uuid,uuid,uuid,text,bigint)','EXECUTE') then raise exception 'RW_RECEIVE_BROWSER_GRANTED';end if;
end $test$;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';ing uuid:='00000000-0000-0000-0000-000000000051';tr uuid;
begin
 select id into strict tr from public.rw_warehouse_transfers where tenant_id=t and status='received';
 if (select count(*) from public.stock_movements where tenant_id=t and branch_id=b and ref_id=tr and movement_type='rw_transfer_receipt' and quantity_delta=1)<>1 then raise exception 'RW_MOVEMENT_TYPE_MISMATCH';end if;
 begin insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,created_by) values(t,b,ing,'manual_adjustment',1,'SYNTHETIC unauthorized',a);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'Manual stock adjustment requires approval.' then raise;end if;end;
 begin insert into public.stock_movements(tenant_id,branch_id,ingredient_id,movement_type,quantity_delta,reason,created_by,ref_table,ref_id,request_id) values(t,b,ing,'rw_transfer_receipt',1,'SYNTHETIC forged',a,'rw_warehouse_transfers',tr,'rw-receive:00000000-0000-0000-0000-000000000999');raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_TRANSFER_MOVEMENT_UNVERIFIED' then raise;end if;end;
 begin update public.stock_movements set reason='SYNTHETIC mutation' where tenant_id=t and ref_id=tr and movement_type='rw_transfer_receipt';raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_TRANSFER_MOVEMENT_IMMUTABLE' then raise;end if;end;
 begin delete from public.stock_movements where tenant_id=t and ref_id=tr and movement_type='rw_transfer_receipt';raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_TRANSFER_MOVEMENT_IMMUTABLE' then raise;end if;end;
 if (select count(*) from public.stock_movements where tenant_id=t and ref_id=tr and movement_type='rw_transfer_receipt' and quantity_delta=1)<>1 then raise exception 'RW_IMMUTABLE_MOVEMENT_LOST';end if;
 if (public.rw_live_inventory_reconcile_v1(t,b,a)->>'status')<>'WAREHOUSE_LEDGER_MATCHED' or (public.rw_live_inventory_reconcile_v1(t,b,a)->>'warehouse_minor')<>'125' or (public.rw_live_inventory_reconcile_v1(t,b,a)->>'in_transit_minor')<>'0' or (public.rw_live_inventory_reconcile_v1(t,b,a)->>'gl_verified')<>'false' then raise exception 'RW_RECONCILE_MISMATCH';end if;
end $test$;
-- Separate transfer after original assertions: partial receipt, over-receipt and replay.
do $partial$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';m uuid:='00000000-0000-0000-0000-000000000955';w uuid:='00000000-0000-0000-0000-000000000951';s uuid:='00000000-0000-0000-0000-000000000953';p uuid:='00000000-0000-0000-0000-000000000970';l uuid;tr uuid;r jsonb;first_req uuid:='00000000-0000-0000-0000-000000000975';last_req uuid:='00000000-0000-0000-0000-000000000976';before_qty numeric;ing uuid;
begin
 perform public.rw_live_create_po_v1(t,b,m,p,'PO-PARTIAL',s,w,'[{"sku":"A","quantity":2,"unit_net_minor":125}]');
 perform public.rw_live_approve_po_v1(t,b,a,p);
 select id into strict l from public.rw_purchase_order_lines where tenant_id=t and order_id=p;
 perform public.rw_live_receive_po_v1(t,b,a,p,l,'00000000-0000-0000-0000-000000000971',2,'SYNTHETIC PARTIAL GR');
 tr:=(public.rw_live_create_transfer_v1(t,w,b,m,'00000000-0000-0000-0000-000000000972','[{"sku":"A","quantity":2}]')->>'transfer_id')::uuid;
 perform public.rw_live_approve_transfer_v1(t,b,a,tr,'00000000-0000-0000-0000-000000000973');
 perform public.rw_live_dispatch_v1(t,b,tr,a,'00000000-0000-0000-0000-000000000974');
 select destination_ingredient_id into strict ing from public.rw_warehouse_transfer_lines where tenant_id=t and transfer_id=tr;
 select quantity_on_hand into before_qty from public.ingredients where id=ing;
 r:=public.rw_live_branch_receive_v1(t,b,tr,m,first_req,'A',1);
 if r->>'status'<>'partially_received' or public.rw_live_branch_receive_v1(t,b,tr,m,first_req,'A',1) is distinct from r then raise exception 'RW_PARTIAL_REPLAY';end if;
 if (select sum(transit_delta) from public.rw_warehouse_ledger where tenant_id=t and transfer_id=tr)<>1 or (select sum(transit_value_delta) from public.rw_warehouse_ledger where tenant_id=t and transfer_id=tr)<>125 then raise exception 'RW_PARTIAL_TRANSIT';end if;
 begin perform public.rw_live_branch_receive_v1(t,b,tr,m,last_req,'A',2);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'OVER_RECEIPT' then raise;end if;end;
 r:=public.rw_live_branch_receive_v1(t,b,tr,m,last_req,'A',1);
 if r->>'status'<>'received' or public.rw_live_branch_receive_v1(t,b,tr,m,last_req,'A',1) is distinct from r then raise exception 'RW_FINAL_REPLAY';end if;
 if (select quantity_on_hand from public.ingredients where id=ing)<>before_qty+2 or (select sum(transit_delta) from public.rw_warehouse_ledger where tenant_id=t and transfer_id=tr)<>0 or (select sum(transit_value_delta) from public.rw_warehouse_ledger where tenant_id=t and transfer_id=tr)<>0 or (select count(*) from public.stock_movements where tenant_id=t and ref_id=tr and movement_type='rw_transfer_receipt')<>2 then raise exception 'RW_PARTIAL_FINAL';end if;
end $partial$;
rollback;
select 'RW LIVE MASTER PO GR TRANSFER EXECUTION AND PRODUCTION MOVEMENT GUARD PASSED';
