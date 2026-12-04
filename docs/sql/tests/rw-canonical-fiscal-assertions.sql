\set ON_ERROR_STOP on
begin;
do $$ begin if current_database()<>'rw_warehouse_test' then raise exception 'DISPOSABLE_DATABASE_REQUIRED';end if;end $$;
insert into public.shifts values('00000000-0000-0000-0000-000000000950','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','open');
update public.products set price=5,metadata='{}',updated_at='2026-12-03T01:00:00Z' where id in ('00000000-0000-0000-0000-000000000041','00000000-0000-0000-0000-000000000042');
update public.ingredients set quantity_on_hand=20,avg_unit_cost=2 where id in ('00000000-0000-0000-0000-000000000051','00000000-0000-0000-0000-000000000052');
insert into public.rw_canonical_test_fiscal_policy values
('00000000-0000-0000-0000-000000000951','00000000-0000-0000-0000-000000000001',null,1,'exclusive',700,2000);
set local role service_role;
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; sh uuid:='00000000-0000-0000-0000-000000000950';
 req uuid:='00000000-0000-0000-0000-000000000952'; oid uuid; r jsonb; s jsonb;
 lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":6,"unit":"piece","revision":"2026-12-03T01:00:00Z"}]';
 policy jsonb:='{"policy_id":"00000000-0000-0000-0000-000000000951","revision":1,"bill_discount":{"kind":"percent","bps":1000},"line_discounts":{"00000000-0000-0000-0000-000000000041":{"kind":"amount","minor":300}}}';
begin
 if has_function_privilege('authenticated','public.rw_fiscal_snapshot_test(uuid,uuid,jsonb,jsonb)','EXECUTE') then raise exception 'RW_BROWSER_GRANTED';end if;
 begin perform public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2600,2600,'retail',jsonb_set(policy,'{revision}','2'));raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_POLICY_CONFLICT' then raise;end if;end;
 begin perform public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2600,2600,'retail',jsonb_set(policy,'{bill_discount,bps}','9000'));raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_DISCOUNT_LIMIT' then raise;end if;end;
 begin perform public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2599,2599,'retail',policy);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_QUOTE_TOTAL_MISMATCH' then raise;end if;end;
 begin perform public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2600,2599,'retail',policy);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_PAYMENT_TOTAL_MISMATCH' then raise;end if;end;
 if exists(select 1 from public.orders where request_id='rw-test:'||req::text) or exists(select 1 from public.rw_canonical_test_quotes where request_key='rw-test:'||req::text)
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>20 then raise exception 'RW_FISCAL_ROLLBACK_FAILED';end if;
 -- Explicit additive VAT / no discount contract, same canonical fixture writer.
 begin
  r:=public.rw_canonical_cash_checkout_test(t,b,a,sh,'00000000-0000-0000-0000-00000000095a',lines,3210,3210,'retail',jsonb_set(jsonb_set(policy,'{line_discounts}','{}'),'{bill_discount}','{"kind":"amount","minor":0}'));
  oid:=(r->>'order_id')::uuid;
  if not exists(select 1 from public.orders where id=oid and subtotal=30 and discount_amount=0 and tax_total=2.10 and grand_total=32.10 and paid_total=32.10 and status='completed') or (select count(*) from public.payments where order_id=oid and amount=32.10)<>1 then raise exception 'RW_ADDITIVE_VAT_CANONICAL_PARITY';end if;
  raise exception 'RW_ADDITIVE_VAT_FIXTURE_ROLLBACK';
 exception when others then if sqlerrm<>'RW_ADDITIVE_VAT_FIXTURE_ROLLBACK' then raise;end if;end;
 if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>20 then raise exception 'RW_ADDITIVE_VAT_FIXTURE_STOCK_ROLLBACK';end if;
 r:=public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2600,2600,'retail',policy);oid:=(r->>'order_id')::uuid;
 select metadata->'rw_fiscal_snapshot' into s from public.orders where id=oid;
 if not(s @> '{"subtotalMinor":3000,"discountMinor":570,"taxableBaseMinor":2430,"vatMinor":170,"grandTotalMinor":2600}') or
 (select count(*) from public.orders where id=oid and subtotal=30 and discount_amount=5.70 and tax_total=1.70 and grand_total=26 and paid_total=26 and status='completed')<>1
 or (select count(*) from public.payments where order_id=oid and amount=26)<>1
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>14 then raise exception 'RW_FISCAL_EXCLUSIVE_FAILED';end if;
 if public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2600,2600,'retail',policy)->>'duplicate'<>'true' then raise exception 'RW_FISCAL_REPLAY_FAILED';end if;
end $test$;
reset role;
insert into public.rw_canonical_test_fiscal_policy values
('00000000-0000-0000-0000-000000000953','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011',2,'inclusive',700,2000);
set local role service_role;
do $test$ declare t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011'; a uuid:='00000000-0000-0000-0000-000000000031'; sh uuid:='00000000-0000-0000-0000-000000000950'; req uuid:='00000000-0000-0000-0000-000000000954'; oid uuid; r jsonb; s jsonb;
 lines jsonb:='[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":6,"unit":"piece","revision":"2026-12-03T01:00:00Z"}]';
 old_policy jsonb:='{"policy_id":"00000000-0000-0000-0000-000000000951","revision":1,"bill_discount":{"kind":"percent","bps":1000},"line_discounts":{"00000000-0000-0000-0000-000000000041":{"kind":"amount","minor":300}}}';
 policy jsonb:='{"policy_id":"00000000-0000-0000-0000-000000000953","revision":2,"bill_discount":{"kind":"percent","bps":1000},"line_discounts":{}}';
begin
 begin perform public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2600,2600,'retail',old_policy);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_POLICY_CONFLICT' then raise;end if;end;
 -- Historical receipt uses the committed policy, not the new branch override.
 if public.rw_canonical_cash_checkout_test(t,b,a,sh,'00000000-0000-0000-0000-000000000952',lines,2600,2600,'retail',old_policy)->>'duplicate'<>'true' then raise exception 'RW_FISCAL_HISTORIC_REPLAY';end if;
 -- Inclusive payment succeeds without rounding the catalog unit price down.
 begin perform public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2700,2699,'retail',policy);raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_PAYMENT_TOTAL_MISMATCH' then raise;end if;end;
 if exists(select 1 from public.orders where request_id='rw-test:'||req::text) or exists(select 1 from public.rw_canonical_test_quotes where request_key='rw-test:'||req::text)
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>14 then raise exception 'RW_FISCAL_INCLUSIVE_ROLLBACK';end if;
 -- A direct call to the canonical RPC must not bypass the linked tender.
 begin
  r:=public.rw_canonical_create_test(t,b,a,sh,req,lines,2700,'retail',policy);
  perform public.complete_pos_payment_tx(t,b,(r->>'order_id')::uuid,a,'[{"method":"cash","amount":27}]','unlinked');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_PAYMENT_LINK_REQUIRED' then raise;end if;end;
 r:=public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2700,2700,'retail',policy);oid:=(r->>'order_id')::uuid;
 select metadata->'rw_fiscal_snapshot' into s from public.orders where id=oid;
 if not(s @> '{"subtotalMinor":3000,"discountMinor":300,"taxableBaseMinor":2523,"vatMinor":177,"grandTotalMinor":2700,"canonicalSubtotalMinor":2804,"canonicalDiscountMinor":281}')
 or (select count(*) from public.orders where id=oid and subtotal=28.04 and discount_amount=2.81 and tax_total=1.77 and grand_total=27 and paid_total=27 and status='completed')<>1
 or (select count(*) from public.order_items where order_id=oid and quantity=6 and unit_price=5 and line_total=30)<>1
 or (select count(*) from public.payments where order_id=oid and amount=27)<>1
 or (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051')<>8 then raise exception 'RW_INCLUSIVE_CHECKOUT_FAILED';end if;
 if public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2700,2700,'retail',policy)->>'duplicate'<>'true' then raise exception 'RW_INCLUSIVE_REPLAY_FAILED';end if;
 begin
  update public.orders set metadata=jsonb_set(metadata,'{rw_fiscal_snapshot,vatMinor}','178') where id=oid;
  perform public.rw_canonical_cash_checkout_test(t,b,a,sh,req,lines,2700,2700,'retail',policy);
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_CANONICAL_RECONCILIATION_FAILED' then raise;end if;end;
 -- Inclusive largest remainder: 3 x 101, discount 1, VAT 20, due 302.
 s:=public.rw_fiscal_snapshot_test(t,b,'[{"product_id":"A","base":1,"price":101},{"product_id":"B","base":1,"price":101},{"product_id":"C","base":1,"price":101}]',
 jsonb_set(policy,'{bill_discount}','{"kind":"amount","minor":1}'));
 if not(s @> '{"discountMinor":1,"grandTotalMinor":302,"vatMinor":20,"taxableBaseMinor":282}') or s->'lines'->0->>'billDiscountMinor'<>'1' then raise exception 'RW_FISCAL_ALLOCATION_FAILED';end if;
end $test$;
-- Legacy financial invariant is preserved even in an RW tenant.
do $legacy$ declare r record;t uuid:='00000000-0000-0000-0000-000000000001';b uuid:='00000000-0000-0000-0000-000000000011';a uuid:='00000000-0000-0000-0000-000000000031';sh uuid:='00000000-0000-0000-0000-000000000950';
begin
 select * into r from public.create_pos_order_tx(t,b,sh,a,'takeaway','pos',null,null,null,null,5,0,0,p_items=>'[{"product_id":"00000000-0000-0000-0000-000000000041","quantity":1,"unit_price":5}]',p_request_id=>'legacy-fiscal-guard');
 begin
  update public.orders set subtotal=4.99,total_amount=4.99,grand_total=4.99 where id=r.order_id;
  -- Use two satang to exercise the original tolerance, not a new policy.
  update public.orders set subtotal=4.98,total_amount=4.98,grand_total=4.98 where id=r.order_id;
  perform public.complete_pos_payment_tx(t,b,r.order_id,a,'[{"method":"cash","amount":4.98}]','legacy-fiscal-guard');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'ORDER_FINANCIAL_INVARIANT_VIOLATION:ITEM_SUBTOTAL_MISMATCH' then raise;end if;end;
 begin
  update public.orders set metadata='{"rw_fiscal_snapshot":{"vatMinor":1}}' where id=r.order_id;
  perform public.complete_pos_payment_tx(t,b,r.order_id,a,'[{"method":"cash","amount":5}]','legacy-fiscal-guard');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'RW_FISCAL_QUOTE_REQUIRED' then raise;end if;end;
 perform public.complete_pos_payment_tx(t,b,r.order_id,a,'[{"method":"cash","amount":5}]','legacy-fiscal-guard');
 if (select count(*) from public.payments where order_id=r.order_id and amount=5)<>1 then raise exception 'LEGACY_PAYMENT_REGRESSION';end if;
end $legacy$;
rollback;
select 'RW CANONICAL FISCAL SNAPSHOT / CHECKOUT PASSED';
