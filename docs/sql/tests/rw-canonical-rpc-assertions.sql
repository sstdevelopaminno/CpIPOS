\set ON_ERROR_STOP on
begin;
insert into public.shifts values('00000000-0000-0000-0000-000000000901','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open');
insert into public.branch_inventory_settings values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',false);
update public.products set price=5,metadata='{"rw_wholesale_price":4,"rw_wholesale_min_pieces":6,"rw_pack_pieces":3,"rw_carton_pieces":6}',updated_at='2026-11-29T00:00:00Z' where id='00000000-0000-0000-0000-000000000041';
update public.ingredients set quantity_on_hand=20,avg_unit_cost=2.25 where id='00000000-0000-0000-0000-000000000051';
set local role service_role;
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';sh uuid:='00000000-0000-0000-0000-000000000901';
 req uuid:='00000000-0000-0000-0000-000000000902';pay uuid:='00000000-0000-0000-0000-000000000903'; oid uuid; r jsonb; legacy record;
 lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit":"carton","revision":"2026-11-29T00:00:00Z"}]';
begin
 if has_function_privilege('authenticated','public.rw_canonical_create_test(uuid,uuid,uuid,uuid,uuid,jsonb,bigint)','EXECUTE') then raise exception 'RW_BROWSER_GRANTED';end if;
 begin perform public.rw_canonical_create_test(t,b,a,sh,req,lines,1);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_QUOTE_TOTAL_MISMATCH' then raise;end if;end;
 begin perform public.rw_canonical_create_test(t,b,a,sh,req,replace(lines::text,'2026-11-29','2026-11-28')::jsonb,2400);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_PRICE_REVISION_CONFLICT' then raise;end if;end;
 if exists(select 1 from public.rw_canonical_test_quotes) then raise exception 'FAILED_QUOTE_PERSISTED';end if;
 r:=public.rw_canonical_create_test(t,b,a,sh,req,lines,2400);oid:=(r->>'order_id')::uuid;
 if r->>'duplicate'<>'false' or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>14 then raise exception 'RW_CANONICAL_CREATE';end if;
 if public.rw_canonical_create_test(t,b,a,sh,req,lines,2400)->>'duplicate'<>'true' then raise exception 'RW_CREATE_REPLAY';end if;
 begin perform public.rw_canonical_pay_test(t,b,a,oid,pay,'cash',2399);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_PAYMENT_TOTAL_MISMATCH' then raise;end if;end;
 r:=public.rw_canonical_pay_test(t,b,a,oid,pay,'cash',2400);
 if r->>'duplicate'<>'false' or public.rw_canonical_pay_test(t,b,a,oid,pay,'cash',2400)->>'duplicate'<>'true' then raise exception 'RW_PAYMENT_REPLAY';end if;
 if (select count(*) from public.payments where order_id=oid)<>1 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>14 then raise exception 'RW_DOUBLE_PAYMENT_OR_STOCK';end if;
 -- Legacy trigger must still reject a wholesale price without an authoritative quote.
 begin perform public.create_pos_order_tx(t,b,sh,a,'takeaway','pos',null,null,null,null,4,0,0,p_items=>'[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit_price":4}]',p_request_id=>'legacy-bad');raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm not like 'UNTRUSTED_UNIT_PRICE:%' then raise;end if;end;
 select * into legacy from public.create_pos_order_tx(t,b,sh,a,'takeaway','pos',null,null,null,null,5,0,0,p_items=>'[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit_price":5}]',p_request_id=>'legacy-good');
 if legacy.duplicate_request or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>13 then raise exception 'LEGACY_REGRESSION';end if;
 -- A wrong tender amount fails AFTER canonical creation, proving rollback of
 -- the entire checkout and its stock movements, not just the payment.
 begin perform public.rw_canonical_cash_checkout_test(t,b,a,sh,'00000000-0000-0000-0000-000000000904',lines,2400,2399);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_PAYMENT_TOTAL_MISMATCH' then raise;end if;end;
 if exists(select 1 from public.orders where request_id='rw-test:00000000-0000-0000-0000-000000000904')
 or exists(select 1 from public.rw_canonical_test_quotes where request_key='rw-test:00000000-0000-0000-0000-000000000904')
 or exists(select 1 from public.rw_canonical_test_payment_links where request_key='rw-payment:00000000-0000-0000-0000-000000000904')
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>13
 then raise exception 'RW_CHECKOUT_ROLLBACK_FAILED';end if;
 r:=public.rw_canonical_cash_checkout_test(t,b,a,sh,'00000000-0000-0000-0000-000000000904',lines,2400,2400);oid:=(r->>'order_id')::uuid;
 if r->>'duplicate'<>'false' or (r->>'paid_minor')::bigint<>2400 or (r->>'cogs_snapshot_minor')::bigint<>1350
 or r->>'gl_posted'<>'false' then raise exception 'RW_ATOMIC_CHECKOUT';end if;
 if public.rw_canonical_cash_checkout_test(t,b,a,sh,'00000000-0000-0000-0000-000000000904',lines,2400,2400)->>'duplicate'<>'true'
 then raise exception 'RW_ATOMIC_CHECKOUT_REPLAY';end if;
 if (select count(*) from public.payments where order_id=oid)<>1 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>7
 then raise exception 'RW_ATOMIC_CHECKOUT_DUPLICATED';end if;
 if has_function_privilege('authenticated','public.rw_canonical_cash_checkout_test(uuid,uuid,uuid,uuid,uuid,jsonb,bigint,bigint)','EXECUTE') then raise exception 'RW_BROWSER_GRANTED';end if;
end $test$;
rollback;
select 'RW CANONICAL RPC SNAPSHOT INTEGRATION PASSED';
