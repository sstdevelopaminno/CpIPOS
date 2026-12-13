\set ON_ERROR_STOP on
savepoint rw_native_tier_rehearsal;
\ir ../rw-native-tier-checkout-rehearsal.sql
\ir rw-procurement-native-integration-setup.sql
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; s uuid:='00000000-0000-0000-0000-000000000992'; p uuid:='00000000-0000-0000-0000-000000000041'; i uuid:='00000000-0000-0000-0000-000000000051'; tax uuid:='00000000-0000-0000-0000-0000000009a1'; req uuid:='00000000-0000-0000-0000-000000000b71'; rev text:='2026-12-05T00:00:00Z'; taxrev text:='2026-12-03T06:00:00Z'; lines jsonb; x jsonb; oid uuid; m jsonb:='{"rw_price_tiers_v1":[{"minBaseUnits":6,"unitPriceSatang":2300},{"minBaseUnits":24,"unitPriceSatang":2200},{"minBaseUnits":48,"unitPriceSatang":2050}],"rw_wholesale_price":23,"rw_wholesale_min_pieces":6,"rw_pack_pieces":6,"rw_carton_pieces":24}';
begin
 -- Price fixture only; the stock and cost come from the preceding purchase/transfer chain.
 update public.products set price=25,metadata=m,updated_at=rev::timestamptz where id=p;
 if not exists(select 1 from public.ingredients where id=i and quantity_on_hand=60 and round(avg_unit_cost,4)=8.4) then raise exception 'RW_E2E_STOCK_INPUT';end if;
 lines:=jsonb_build_array(jsonb_build_object('product_id',p,'unit','carton','quantity',2,'revision',rev));
 begin perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,110400,120000,'wholesale',tax,taxrev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_QUOTE_CONFLICT' then raise;end if;end;
 begin update public.products set metadata=m||'{"rw_wholesale_price":24}'::jsonb where id=p;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,98400,100000,'wholesale',tax,taxrev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_TIERS' then raise;end if;end;
 begin update public.products set updated_at=rev::timestamptz+interval '1 second' where id=p;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,98400,100000,'wholesale',tax,taxrev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_CATALOG_CONFLICT' then raise;end if;end;
 if exists(select 1 from public.rw_checkout_quotes where request_id=req) or (select quantity_on_hand from public.ingredients where id=i)<>60 then raise exception 'RW_TIER_REJECTION_SIDE_EFFECT';end if;
 x:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,98400,100000,'wholesale',tax,taxrev);oid:=(x->>'orderId')::uuid;
 if not(x @> '{"paidMinor":98400,"changeMinor":1600,"duplicate":false}') or not exists(select 1 from public.order_items where order_id=oid and product_id=p and quantity=48 and unit_price=20.5 and line_total=984) or (select quantity_on_hand from public.ingredients where id=i)<>12 or (select count(*) from public.payments where order_id=oid)<>1 or (select count(*) from public.stock_movements where ref_id=oid and ingredient_id=i and quantity_delta=-48 and movement_type='sale_deduction')<>1 then raise exception 'RW_NATIVE_TIER_EFFECTS';end if;
 if not exists(select 1 from public.rw_checkout_quote_lines where tenant_id=t and branch_id=b and request_id=req and product_id=p and base_quantity=48 and net_minor=98400 and cogs_minor=40320) then raise exception 'RW_E2E_NATIVE_COST_SNAPSHOT';end if;
 if not exists(select 1 from public.rw_checkout_quotes q join public.rw_checkout_tenders d using(tenant_id,branch_id,request_id) where q.tenant_id=t and q.branch_id=b and q.request_id=req and q.order_id=oid and q.net_minor=98400 and d.cash_minor=98400 and d.change_minor=1600) then raise exception 'RW_E2E_NATIVE_TENDER';end if;
 if (select coalesce(sum(branch_delta),0) from public.rw_warehouse_ledger where tenant_id=t and warehouse_id='00000000-0000-0000-0000-000000000e02' and sku='A')<>48 or (select coalesce(sum(transit_delta),0) from public.rw_warehouse_ledger where tenant_id=t and warehouse_id='00000000-0000-0000-0000-000000000e02' and sku='A')<>0 then raise exception 'RW_E2E_STOCK_CONSERVATION';end if;
 if 98400-(select cogs_minor from public.rw_checkout_quote_lines where tenant_id=t and branch_id=b and request_id=req and product_id=p)<>58080 then raise exception 'RW_E2E_NATIVE_PROFIT';end if;
 update public.products set metadata=m||'{"rw_price_tiers_v1":[],"rw_wholesale_price":null,"rw_wholesale_min_pieces":null}'::jsonb,updated_at=rev::timestamptz+interval '1 second' where id=p;
 if not(public.rw_checkout_cash_v1(t,b,a,s,req,lines,98400,100000,'wholesale',tax,taxrev) @> '{"duplicate":true}') or (select quantity_on_hand from public.ingredients where id=i)<>12 or (select count(*) from public.payments where order_id=oid)<>1 then raise exception 'RW_NATIVE_TIER_HISTORICAL_REPLAY';end if;
end $test$;
\ir ../rw-native-cash-originals-report-candidate.sql
set local role service_role;
do $report$
declare t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';day date:=(now() at time zone 'Asia/Bangkok')::date;x jsonb;
begin
 x:=public.rw_native_cash_originals_candidate(t,b,a,day,day);
 if not(x @> '{"receiptCount":2,"mismatchCount":0,"netMinor":"101550","vatMinor":"0","paidMinor":"101550","cogsMinor":"41520","profitMinor":"60030","refundAdjusted":false}') then raise exception 'RW_E2E_NATIVE_REPORT';end if;
 if not(public.rw_native_cash_originals_candidate(t,b,a,day-1,day-1) @> '{"receiptCount":0,"mismatchCount":0,"netMinor":"0"}') then raise exception 'RW_E2E_NATIVE_DATE';end if;
 if has_function_privilege('authenticated','public.rw_native_cash_originals_candidate(uuid,uuid,uuid,date,date)','execute') then raise exception 'RW_E2E_NATIVE_REPORT_ACL';end if;
end $report$;
reset role;
-- Pending valuation must block native original profit as well as credit profit.
-- Use the same synthetic branch only; savepoint rollback removes this marker.
update public.products set metadata=coalesce(metadata,'{}'::jsonb)||'{"rw_opening_valuation_status":"pending_cost"}'::jsonb
 where tenant_id='00000000-0000-0000-0000-000000000001' and branch_id='00000000-0000-0000-0000-000000000011' and id='00000000-0000-0000-0000-000000000041';
set local role service_role;
do $pending$
begin
 begin
  perform public.rw_native_cash_originals_candidate('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031',current_date,current_date);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_OPENING_VALUATION_INCOMPLETE' then raise;end if;end;
end $pending$;
reset role;
rollback to savepoint rw_native_tier_rehearsal;
release savepoint rw_native_tier_rehearsal;
select 'RW NATIVE MULTI-TIER CASH / 48 PIECE STOCK / HISTORICAL REPLAY PASSED (ROLLBACK ONLY)';
select 'RW PURCHASE / AP / TRANSFER GL / WEIGHTED COST / NATIVE CASH / STOCK CONSERVATION PASSED (ROLLBACK ONLY)';
