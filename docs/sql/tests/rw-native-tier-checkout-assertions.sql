\set ON_ERROR_STOP on
savepoint rw_native_tier_rehearsal;
\ir ../rw-native-tier-checkout-rehearsal.sql
do $test$
declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; s uuid:='00000000-0000-0000-0000-000000000992'; p uuid:='00000000-0000-0000-0000-000000000041'; i uuid:='00000000-0000-0000-0000-000000000051'; tax uuid:='00000000-0000-0000-0000-0000000009a1'; req uuid:='00000000-0000-0000-0000-000000000b71'; rev text:='2026-12-05T00:00:00Z'; taxrev text:='2026-12-03T06:00:00Z'; lines jsonb; x jsonb; oid uuid; m jsonb:='{"rw_price_tiers_v1":[{"minBaseUnits":6,"unitPriceSatang":2300},{"minBaseUnits":24,"unitPriceSatang":2200},{"minBaseUnits":48,"unitPriceSatang":2050}],"rw_wholesale_price":23,"rw_wholesale_min_pieces":6,"rw_pack_pieces":6,"rw_carton_pieces":24}';
begin
 -- Fixture-only price/stock seed; previous catalog suite verifies persistence.
 update public.products set price=25,metadata=m,updated_at=rev::timestamptz where id=p;
 update public.ingredients set quantity_on_hand=60 where id=i;
 lines:=jsonb_build_array(jsonb_build_object('product_id',p,'unit','carton','quantity',2,'revision',rev));
 begin perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,110400,120000,'wholesale',tax,taxrev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_QUOTE_CONFLICT' then raise;end if;end;
 begin update public.products set metadata=m||'{"rw_wholesale_price":24}'::jsonb where id=p;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,98400,100000,'wholesale',tax,taxrev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_INVALID_TIERS' then raise;end if;end;
 begin update public.products set updated_at=rev::timestamptz+interval '1 second' where id=p;
 perform public.rw_checkout_cash_v1(t,b,a,s,req,lines,98400,100000,'wholesale',tax,taxrev);raise exception 'EXPECTED_FAILURE';exception when others then if sqlerrm<>'RW_LIVE_CATALOG_CONFLICT' then raise;end if;end;
 if exists(select 1 from public.rw_checkout_quotes where request_id=req) or (select quantity_on_hand from public.ingredients where id=i)<>60 then raise exception 'RW_TIER_REJECTION_SIDE_EFFECT';end if;
 x:=public.rw_checkout_cash_v1(t,b,a,s,req,lines,98400,100000,'wholesale',tax,taxrev);oid:=(x->>'orderId')::uuid;
 if not(x @> '{"paidMinor":98400,"changeMinor":1600,"duplicate":false}') or not exists(select 1 from public.order_items where order_id=oid and product_id=p and quantity=48 and unit_price=20.5 and line_total=984) or (select quantity_on_hand from public.ingredients where id=i)<>12 or (select count(*) from public.payments where order_id=oid)<>1 or (select count(*) from public.stock_movements where ref_id=oid and ingredient_id=i and quantity_delta=-48 and movement_type='sale_deduction')<>1 then raise exception 'RW_NATIVE_TIER_EFFECTS';end if;
 update public.products set metadata=m||'{"rw_price_tiers_v1":[],"rw_wholesale_price":null,"rw_wholesale_min_pieces":null}'::jsonb,updated_at=rev::timestamptz+interval '1 second' where id=p;
 if not(public.rw_checkout_cash_v1(t,b,a,s,req,lines,98400,100000,'wholesale',tax,taxrev) @> '{"duplicate":true}') or (select quantity_on_hand from public.ingredients where id=i)<>12 or (select count(*) from public.payments where order_id=oid)<>1 then raise exception 'RW_NATIVE_TIER_HISTORICAL_REPLAY';end if;
end $test$;
rollback to savepoint rw_native_tier_rehearsal;
release savepoint rw_native_tier_rehearsal;
select 'RW NATIVE MULTI-TIER CASH / 48 PIECE STOCK / HISTORICAL REPLAY PASSED (ROLLBACK ONLY)';
