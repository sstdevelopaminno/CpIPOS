\set ON_ERROR_STOP on
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if; end $$;
begin;
insert into public.users_profiles(id) values ('00000000-0000-0000-0000-000000000034');
insert into public.user_branch_roles values ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000034','manager');
insert into public.rw_warehouses(tenant_id,id,code,name) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000401','PO-TEST','Synthetic procurement');
insert into public.rw_warehouse_balances(tenant_id,warehouse_id,sku) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000401','X'),
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000401','Y');
set local role service_role;
do $$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 owner_id uuid:='00000000-0000-0000-0000-000000000031'; manager_id uuid:='00000000-0000-0000-0000-000000000034';
 w uuid:='00000000-0000-0000-0000-000000000401'; s uuid:='00000000-0000-0000-0000-000000000402';
 po uuid:='00000000-0000-0000-0000-000000000403'; bad_po uuid:='00000000-0000-0000-0000-000000000404';
 self_po uuid:='00000000-0000-0000-0000-000000000405'; l uuid; result jsonb;
 lines jsonb:='[{"sku":"X","quantity":3,"unit_net_minor":333},{"sku":"Y","quantity":2,"unit_net_minor":250}]';
begin
 if has_table_privilege('authenticated','public.rw_purchase_orders','SELECT')
 or has_function_privilege('anon','public.rw_approve_purchase_order_candidate(uuid,uuid,uuid,uuid)','EXECUTE')
 then raise exception 'BROWSER_ACCESS_GRANTED'; end if;
 if public.rw_create_supplier_candidate(t,b,owner_id,s,'SUP-1','Synthetic supplier')<>s then raise exception 'SUPPLIER_CREATE'; end if;
 if public.rw_create_supplier_candidate(t,b,owner_id,s,'SUP-1','Synthetic supplier')<>s then raise exception 'SUPPLIER_RETRY'; end if;
 begin perform public.rw_create_supplier_candidate(t,b,manager_id,s,'SUP-1','Synthetic supplier'); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise; end if; end;
 begin perform public.rw_create_purchase_order_candidate(t,b,manager_id,bad_po,'BAD',s,w,'[{"sku":"X","quantity":1,"unit_net_minor":10},{"sku":"X","quantity":2,"unit_net_minor":10}]'); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'DUPLICATE_SKU' then raise; end if; end;
 begin perform public.rw_create_purchase_order_candidate(t,b,manager_id,bad_po,'BAD',s,w,'[{"sku":"X","quantity":1,"unit_net_minor":10},{"sku":"UNKNOWN","quantity":2,"unit_net_minor":10}]'); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'SKU_NOT_REGISTERED' then raise; end if; end;
 if exists(select 1 from public.rw_purchase_orders where tenant_id=t and id=bad_po) then raise exception 'INVALID_PO_PERSISTED'; end if;
 perform public.rw_create_purchase_order_candidate(t,b,manager_id,po,'PO-1',s,w,lines);
 if public.rw_create_purchase_order_candidate(t,b,manager_id,po,'PO-1',s,w,lines)<>po then raise exception 'PO_RETRY'; end if;
 begin perform public.rw_create_purchase_order_candidate(t,b,manager_id,po,'PO-CHANGED',s,w,lines); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'REQUEST_CONFLICT' then raise; end if; end;
 if (select status='draft' and net_minor=1499 from public.rw_purchase_orders where tenant_id=t and id=po) is distinct from true then raise exception 'PO_TOTAL'; end if;
 select id into l from public.rw_purchase_order_lines where tenant_id=t and order_id=po and sku='X';
 begin perform public.rw_receive_verified_purchase_candidate(t,l,owner_id,'00000000-0000-0000-0000-000000000410',1); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'PURCHASE_LINE_NOT_FOUND' then raise; end if; end;
 begin perform public.rw_approve_purchase_order_candidate(t,b,manager_id,po); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise; end if; end;
 perform public.rw_create_purchase_order_candidate(t,b,owner_id,self_po,'PO-SELF',s,w,lines);
 begin perform public.rw_approve_purchase_order_candidate(t,b,owner_id,self_po); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'SEPARATE_APPROVER_REQUIRED' then raise; end if; end;
 perform public.rw_approve_purchase_order_candidate(t,b,owner_id,po);
 perform public.rw_approve_purchase_order_candidate(t,b,owner_id,po);
 if (select count(*) from public.rw_verified_purchase_lines where tenant_id=t and source_document='rw-po:'||po::text)<>2 then raise exception 'APPROVAL_SNAPSHOT_COUNT'; end if;
 if (select sum(quantity) from public.rw_warehouse_balances where tenant_id=t and warehouse_id=w)<>0 then raise exception 'APPROVAL_MOVED_STOCK'; end if;
 begin perform public.rw_receive_approved_po_candidate(t,b,owner_id,bad_po,l,'00000000-0000-0000-0000-000000000410',2); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'PURCHASE_LINE_NOT_FOUND' then raise; end if; end;
 begin perform public.rw_receive_approved_po_candidate(t,'00000000-0000-0000-0000-000000000012',owner_id,po,l,'00000000-0000-0000-0000-000000000410',2); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'FORBIDDEN_PROCUREMENT' then raise; end if; end;
 result:=public.rw_receive_approved_po_candidate(t,b,owner_id,po,l,'00000000-0000-0000-0000-000000000410',2);
 if (result->>'receipt_cost_minor')::bigint<>666 or (result->>'remaining_quantity')::bigint<>1 then raise exception 'APPROVED_PO_RECEIPT'; end if;
 if (select quantity=2 and carrying_minor=666 from public.rw_warehouse_balances where tenant_id=t and warehouse_id=w and sku='X') is distinct from true then raise exception 'APPROVED_PO_STOCK'; end if;
end $$;
rollback;
select 'SUPPLIER AND PO APPROVAL PASSED';
