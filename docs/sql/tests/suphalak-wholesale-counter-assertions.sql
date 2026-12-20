begin;
do $test$
declare
 t uuid:='5abc8248-7218-43fa-8e93-a3c64b74b81e'; b uuid:='deb0edfd-28eb-4e4f-ac2b-b31521818f71';
 a uuid:='00000000-0000-0000-0000-000000000031'; sh uuid:='00000000-0000-0000-0000-000000000801';
 sid uuid:='00000000-0000-0000-0000-000000000802'; stock_id uuid:='00000000-0000-0000-0000-000000000804';
 lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000803","quantity":1,"unit_price":65,"notes":null},{"product_id":"00000000-0000-0000-0000-000000000803","quantity":2,"unit_price":58,"notes":"ขายส่ง","rw_price_mode":"wholesale"}]';
 rid text:='pos-sale-rw-00000000-0000-0000-0000-000000000811'; rid2 text:='pos-sale-rw-00000000-0000-0000-0000-000000000812';
 r record; oid uuid; oid2 uuid; bad jsonb;
begin
 if public.suphalak_wholesale_ready_v1(t,b) then raise exception 'RELEASE_NOT_DORMANT'; end if;
 if has_function_privilege('authenticated','public.create_suphalak_wholesale_order_tx_v1(uuid,uuid,uuid,uuid,uuid,text,text,numeric,numeric,numeric,numeric,jsonb,jsonb,text,text)','EXECUTE') or
 has_table_privilege('service_role','app.suphalak_wholesale_permit_v1','INSERT') then raise exception 'PRIVILEGE_LEAK'; end if;
 begin perform public.create_suphalak_wholesale_order_tx_v1(t,b,sh,a,sid,null,null,181,0,0,181,'{}',lines,rid,null); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_WHOLESALE_SCOPE_DENIED' then raise;end if;end;
 update app.suphalak_wholesale_release_v1 set enabled=true;
 if not public.suphalak_wholesale_ready_v1(t,b) or public.suphalak_wholesale_ready_v1(t,'00000000-0000-0000-0000-000000000099') then raise exception 'BAD_SCOPE';end if;
 set local role service_role;
 begin perform public.create_suphalak_wholesale_order_tx_v1(t,'00000000-0000-0000-0000-000000000099',sh,a,sid,null,null,181,0,0,181,'{}',lines,rid,null); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_WHOLESALE_SCOPE_DENIED' then raise;end if;end;
 begin perform public.create_suphalak_wholesale_order_tx_v1(t,b,sh,a,'00000000-0000-0000-0000-000000000099',null,null,181,0,0,181,'{}',lines,rid,null); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_WHOLESALE_SESSION_DENIED' then raise;end if;end;
 -- Spoofing notes and mode on plain RPC does not issue a permit.
 begin perform public.create_pos_order_tx(t,b,sh,a,'takeaway','walk_home',null,null,null,null,181,0,0,p_items=>lines,p_request_id=>rid); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm not like 'UNTRUSTED_UNIT_PRICE:%' then raise;end if;end;
 bad:=jsonb_set(lines,'{1,unit_price}','50');
 begin perform public.create_suphalak_wholesale_order_tx_v1(t,b,sh,a,sid,null,null,165,0,0,165,'{}',bad,rid,null); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_WHOLESALE_PRICE_CHANGED' then raise;end if;end;
 begin perform public.create_suphalak_wholesale_order_tx_v1(t,b,sh,a,sid,null,null,180,0,0,180,'{}',lines,rid,null); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_WHOLESALE_INVALID_TOTAL' then raise;end if;end;
 select * into r from public.create_suphalak_wholesale_order_tx_v1(t,b,sh,a,sid,null,null,181,0,0,181,'{}',lines,rid,null); oid:=r.order_id;
 if r.duplicate_request or (select count(*) from public.order_items where order_id=oid)<>2 or
 (select sum(line_total) from public.order_items where order_id=oid)<>181 or
 (select quantity_on_hand from public.ingredients where id=stock_id)<>9 then raise exception 'MIXED_STOCK_TOTAL';end if;
 select * into r from public.create_suphalak_wholesale_order_tx_v1(t,b,sh,a,sid,null,null,181,0,0,181,'{}',lines,rid,null);
 if not r.duplicate_request or r.order_id<>oid then raise exception 'ORDER_RETRY';end if;
 begin perform public.create_suphalak_wholesale_order_tx_v1(t,b,sh,a,sid,null,null,181,0,0,181,'{"changed":true}',lines,rid,null); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_WHOLESALE_REQUEST_CONFLICT' then raise;end if;end;
 begin perform public.complete_pos_payment_tx(t,b,oid,a,'[{"method":"cash","amount":180}]','pay-test-1');raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'PAYMENT_TOTAL_MISMATCH' then raise;end if;end;
 perform public.complete_pos_payment_tx(t,b,oid,a,'[{"method":"cash","amount":181}]','pay-test-1');
 perform public.complete_pos_payment_tx(t,b,oid,a,'[{"method":"cash","amount":181}]','pay-test-1');
 if (select count(*) from public.payments where order_id=oid)<>1 or (select paid_total from public.orders where id=oid)<>181 then raise exception 'CASH_RETRY';end if;
 select * into r from public.create_suphalak_wholesale_order_tx_v1(t,b,sh,a,sid,null,null,181,1,2,182,'{"tax_lines":[]}',lines,rid2,null);oid2:=r.order_id;
 perform public.complete_pos_payment_tx(t,b,oid2,a,'[{"method":"bank_transfer","amount":182}]','pay-test-2');
 if (select count(*) from public.payments where order_id=oid2 and method='bank_transfer' and amount=182)<>1 or
 (select total_amount from public.orders where id=oid2)<>182 or (select quantity_on_hand from public.ingredients where id=stock_id)<>6 then raise exception 'TRANSFER_TAX_STOCK';end if;
 bad:=jsonb_set(lines,'{1,quantity}','10');
 begin perform public.create_suphalak_wholesale_order_tx_v1(t,b,sh,a,sid,null,null,645,0,0,645,'{}',bad,'pos-sale-rw-00000000-0000-0000-0000-000000000813',null); raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm not like 'INSUFFICIENT_STOCK:%' then raise;end if;end;
 if (select quantity_on_hand from public.ingredients where id=stock_id)<>6 or (select count(*) from public.orders where tenant_id=t)<>2 then raise exception 'ROLLBACK_FAILED';end if;
 reset role;
 if exists(select 1 from app.suphalak_wholesale_permit_v1) then raise exception 'PERMIT_LEAK';end if;
end $test$;
rollback;
select 'SUPHALAK WHOLESALE MIXED/CASH/TRANSFER/REPLAY/SCOPE/STOCK/PRICE PASS';
