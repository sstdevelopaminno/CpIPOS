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
 begin
  update public.orders set cash_received=151,change_amount=51 where id=public.fixture_id(94);
  raise exception 'OPEN_SHIFT_TENDER_CHANGED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_RECEIPT_TENDER_IMMUTABLE' then raise;end if;end;
 -- A split sale's cash snapshot is based on cash tender, not the order total.
 update public.orders set cash_received=70,change_amount=10 where id=public.fixture_id(95);
 if not exists(select 1 from public.orders where id=public.fixture_id(95) and cash_received=70 and change_amount=10)
 then raise exception 'SPLIT_CASH_SNAPSHOT_FAILED';end if;
 update public.shifts set status='closed',expected_cash=170,actual_cash=170,closing_cash=170 where id=public.fixture_id(90);
 begin
  update public.orders set cash_received=151,change_amount=51 where id=public.fixture_id(94);
  raise exception 'CLOSED_SHIFT_TENDER_CHANGED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_RECEIPT_TENDER_IMMUTABLE' then raise;end if;end;
 if not exists(select 1 from public.orders where id=public.fixture_id(94) and cash_received=150 and change_amount=50)
 then raise exception 'ORIGINAL_RECEIPT_TENDER_LOST';end if;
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

-- Rehearse transfer-verification evidence and one-minor-unit tolerance separately;
-- fixture changes are rolled back to preserve prior invariant counts.
begin;
insert into public.shifts(id,tenant_id,branch_id,status,opened_by,metadata,opened_at,opening_cash)
 values(public.fixture_id(220),public.fixture_id(10),public.fixture_id(11),'open',public.fixture_id(1),'{"business_shift_mode":"optical_daily","optical_country":"LA","optical_currency":"LAK","optical_timezone":"Asia/Vientiane"}',(date_trunc('day',now() at time zone 'Asia/Vientiane') at time zone 'Asia/Vientiane'),10);
insert into public.orders(id,tenant_id,branch_id,status,subtotal,total_amount,grand_total,shift_id,metadata)
 select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),'queued',100,100,100,public.fixture_id(220),'{"currency_code":"LAK"}' from unnest(array[221,222])n;
insert into public.order_items select public.fixture_id(n),public.fixture_id(10),public.fixture_id(11),public.fixture_id(30),1,100 from unnest(array[221,222])n;
insert into public.manager_pin_approvals values(public.fixture_id(223),public.fixture_id(10),public.fixture_id(11),'cancel_bill','orders',public.fixture_id(222),public.fixture_id(1),public.fixture_id(3),now()+interval '5 minutes',null);
insert into public.transfer_payment_verifications values(public.fixture_id(222),public.fixture_id(10),public.fixture_id(11));
set local role service_role;
do $$declare r record;begin
 begin
  perform * from public.optical_cancel_unpaid_pending_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(220),public.fixture_id(222),public.fixture_id(1),public.fixture_id(223),'manager confirmed no tender',true);
  raise exception 'TRANSFER_EVIDENCE_CANCELLED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_CANCEL_FINANCIAL_REVIEW_REQUIRED' then raise;end if;end;
 select * into r from public.optical_complete_pos_payment_tx(public.fixture_id(10),public.fixture_id(11),public.fixture_id(221),public.fixture_id(1),'[{"method":"cash","amount":60},{"method":"bank_transfer","amount":39.99}]','combined-tolerance');
 if r.total_paid<>99.99 or r.duplicate_request then raise exception 'COMBINED_TOLERANCE_PAYMENT_FAILED';end if;
end$$;
reset role;
-- This synthetic status change is deliberately used to test the settlement
-- defense in depth even if a different writer bypassed the cancellation RPC.
update public.orders set status='cancelled' where id=public.fixture_id(222);
do $$begin
 begin
  perform * from app.optical_shift_settlement_v1(public.fixture_id(220),public.fixture_id(10),public.fixture_id(11));
  raise exception 'TRANSFER_EVIDENCE_SETTLED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_SETTLEMENT_ORDER_NEEDS_REVIEW' then raise;end if;end;
end$$;
delete from public.transfer_payment_verifications where order_id=public.fixture_id(222);
do $$declare r record;begin
 select * into strict r from app.optical_shift_settlement_v1(public.fixture_id(220),public.fixture_id(10),public.fixture_id(11));
 if (r.legacy_cash,r.legacy_transfer,r.drawer_expected) is distinct from (60::numeric,39.99::numeric,70::numeric)
 then raise exception 'COMBINED_TOLERANCE_SETTLEMENT_INVALID';end if;
 update public.shifts set status='closed',expected_cash=70,actual_cash=70,closing_cash=70 where id=public.fixture_id(220);
end$$;
rollback;
select 'PASS: one-minor-unit canonical tolerance settles actual tender; transfer verification blocks cancellation and settlement' as result;
