\set ON_ERROR_STOP on
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED'; end if; end $$;
begin;
insert into public.rw_warehouses(tenant_id,id,code,name) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000301','PURCHASE','Synthetic purchase warehouse');
insert into public.rw_warehouse_balances(tenant_id,warehouse_id,sku) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000301','PO-SKU');
insert into public.rw_verified_purchase_lines(tenant_id,id,source_document,source_line,warehouse_id,sku,currency,ordered_quantity,net_cost_minor,verified_by)
 values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000302','PO-TEST',1,
 '00000000-0000-0000-0000-000000000301','PO-SKU','THB',3,1000,'00000000-0000-0000-0000-000000000031');
set local role service_role;
do $$
declare t uuid:='00000000-0000-0000-0000-000000000001'; l uuid:='00000000-0000-0000-0000-000000000302';
 actor uuid:='00000000-0000-0000-0000-000000000031'; w uuid:='00000000-0000-0000-0000-000000000301';
 r1 uuid:='00000000-0000-0000-0000-000000000311'; r2 uuid:='00000000-0000-0000-0000-000000000312';
 r3 uuid:='00000000-0000-0000-0000-000000000313'; r4 uuid:='00000000-0000-0000-0000-000000000314';
 a jsonb; b jsonb; c jsonb;
begin
 if has_function_privilege('anon','public.rw_receive_verified_purchase_candidate(uuid,uuid,uuid,uuid,bigint)','EXECUTE')
 or has_table_privilege('authenticated','public.rw_verified_purchase_lines','SELECT') then raise exception 'BROWSER_ACCESS_GRANTED'; end if;
 a:=public.rw_receive_verified_purchase_candidate(t,l,actor,r1,1);
 if (a->>'receipt_cost_minor')::bigint<>333 then raise exception 'PARTIAL_COST'; end if;
 if public.rw_receive_verified_purchase_candidate(t,l,actor,r1,1) is distinct from a then raise exception 'RECEIPT_RETRY'; end if;
 begin perform public.rw_receive_verified_purchase_candidate(t,l,actor,r1,2); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'REQUEST_CONFLICT' then raise; end if; end;
 begin perform public.rw_receive_verified_purchase_candidate(t,l,actor,r4,3); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'PURCHASE_OVER_RECEIPT' then raise; end if; end;
 begin perform public.rw_receive_verified_purchase_candidate(t,l,'00000000-0000-0000-0000-000000000099',r4,1); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'FORBIDDEN_WAREHOUSE' then raise; end if; end;
 begin perform public.rw_receive_verified_purchase_candidate(t,'00000000-0000-0000-0000-000000000399',actor,r4,1); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'PURCHASE_LINE_NOT_FOUND' then raise; end if; end;
 b:=public.rw_receive_verified_purchase_candidate(t,l,actor,r2,1);
 c:=public.rw_receive_verified_purchase_candidate(t,l,actor,r3,1);
 if (b->>'receipt_cost_minor')::bigint<>334 or (c->>'receipt_cost_minor')::bigint<>333
 or (c->>'remaining_quantity')::bigint<>0 or (c->>'remaining_cost_minor')::bigint<>0 then raise exception 'COST_RESIDUAL'; end if;
 if (select quantity=3 and carrying_minor=1000 from public.rw_warehouse_balances where tenant_id=t and warehouse_id=w and sku='PO-SKU') is distinct from true then raise exception 'STOCK_RECONCILIATION'; end if;
 if (select count(*) from public.rw_purchase_receipt_events where tenant_id=t and purchase_line_id=l)<>3 then raise exception 'RECEIPT_EVENT_COUNT'; end if;
 if exists(select 1 from public.rw_warehouse_commands where tenant_id=t and request_id=r4) then raise exception 'FAILED_COMMAND_PERSISTED'; end if;
 begin perform public.rw_receive_verified_purchase_candidate(t,l,actor,r4,1); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'PURCHASE_OVER_RECEIPT' then raise; end if; end;
end $$;
reset role;
update public.tenant_subscription_contracts set currency='LAK' where tenant_id='00000000-0000-0000-0000-000000000001';
set local role service_role;
do $$ begin
 begin perform public.rw_receive_verified_purchase_candidate('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000302','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000311',1); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_THB_REQUIRED' then raise; end if; end;
end $$;
rollback;
select 'VERIFIED PURCHASE RECEIPT PASSED';
