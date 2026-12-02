\set ON_ERROR_STOP on
-- Both candidates coexist. Call original recovery functions, not fabricated completed rows.
set session authorization authenticator;
set role service_role;
do $$declare r record;begin
 select * into r from public.optical_resume_pending_cash_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(90),public.fixture_id(94),public.fixture_id(1),public.fixture_id(93),'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',150,100,true);
 if r.total_paid<>100 or r.change_amount<>50 or r.duplicate_request then raise exception 'COMBINED_RESUME_FAILED';end if;
 select * into r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(95),public.fixture_id(1),'[{"method":"cash","amount":60},{"method":"bank_transfer","amount":40}]','combined-split');
 if r.total_paid<>100 or r.duplicate_request then raise exception 'COMBINED_SPLIT_FAILED';end if;
 select * into r from public.optical_cancel_unpaid_pending_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(91),public.fixture_id(96),public.fixture_id(1),public.fixture_id(196),'manager confirmed no tender',true);
 if r.order_status<>'cancelled' or r.duplicate_request then raise exception 'COMBINED_CANCEL_FAILED';end if;
end$$;
reset role;
reset session authorization;
do $$declare r record;begin
 select * into strict r from app.optical_shift_settlement_v1(public.fixture_id(90),public.fixture_id(10),public.fixture_id(11));
 if (r.legacy_cash,r.legacy_transfer,r.optical_cash,r.drawer_expected) is distinct from (160::numeric,40::numeric,0::numeric,170::numeric)
 then raise exception 'COMBINED_CURRENT_SHIFT_TOTAL_INVALID %',r;end if;
 select * into strict r from app.optical_shift_settlement_v1(public.fixture_id(91),public.fixture_id(10),public.fixture_id(11));
 if (r.legacy_cash,r.legacy_transfer,r.optical_cash,r.drawer_expected) is distinct from (0::numeric,0::numeric,20::numeric,30::numeric)
 then raise exception 'COMBINED_HISTORICAL_SHIFT_TOTAL_INVALID %',r;end if;
 update public.shifts set status='closed',expected_cash=170,actual_cash=170,closing_cash=170 where id=public.fixture_id(90);
 update public.shifts set status='closed',expected_cash=30,actual_cash=30,closing_cash=30 where id=public.fixture_id(91);
 begin
  update public.shifts set status='closed',expected_cash=10,actual_cash=10,closing_cash=10 where id=public.fixture_id(92);
  raise exception 'UNRESOLVED_HISTORICAL_CLOSED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_SETTLEMENT_ORDER_NEEDS_REVIEW' then raise;end if;end;
 if (select count(*) from public.shifts where id in(public.fixture_id(90),public.fixture_id(91)) and status='closed')<>2
 or not exists(select 1 from public.shifts where id=public.fixture_id(92) and status='open')
 or not exists(select 1 from public.optical_work_orders where id=public.fixture_id(210) and status='received')
 or exists(select 1 from public.payments where order_id in(public.fixture_id(96),public.fixture_id(97)))
 or exists(select 1 from public.optical_pos_sale_stock_ledger where order_id in(public.fixture_id(96),public.fixture_id(97)))
 or (select on_hand from public.optical_stock_bins where id=public.fixture_id(40))<>3
 then raise exception 'COMBINED_SETTLEMENT_INVARIANT_FAILED';end if;
end$$;
select 'PASS: original cash resume and split settle in current shift; confirmed historical unpaid cancellation and deposit settle old shift; unresolved historical remains open; work order preserved' as result;
