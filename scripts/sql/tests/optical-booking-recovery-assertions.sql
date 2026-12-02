\set ON_ERROR_STOP on
do $$begin
 if has_function_privilege('authenticated','public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)','execute') or has_function_privilege('anon','public.optical_open_with_deposit_due_v1(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,numeric,uuid,uuid,numeric,text,text,uuid,date)','execute')
 then raise exception 'BOOKING_ACL_INVALID';end if;
end$$;
-- Even an elevated SQL caller with forged legacy claims must not satisfy the
-- INVOKER guard unless its effective database role is service_role.
select set_config('request.jwt.claim.role','service_role',false);
do $$begin
 begin
  perform * from public.optical_open_with_deposit_due_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(1),public.fixture_id(231),public.fixture_id(230),public.fixture_id(1),'[]'::jsonb,0,public.fixture_id(233),public.fixture_id(234),35,'cash',null,null,current_date+1);
  raise exception 'LEGACY_CLAIM_ACCEPTED';
 exception when insufficient_privilege then if sqlerrm<>'OPTICAL_DEPOSIT_SERVICE_ROLE_REQUIRED' then raise;end if;end;
end$$;
reset request.jwt.claim.role;
set session authorization authenticator;
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
do $$declare r record;oid uuid;pid uuid;d date:=(now() at time zone 'Asia/Bangkok')::date+1;items jsonb:=jsonb_build_array(jsonb_build_object('product_id',public.fixture_id(30),'quantity',1));begin
 select * into strict r from public.optical_open_with_deposit_due_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(1),public.fixture_id(231),public.fixture_id(230),public.fixture_id(1),items,0,public.fixture_id(233),public.fixture_id(234),35,'cash',null,null,d);
 if r.paid_total<>35 or r.remaining_amount<>65 or r.duplicate_request then raise exception 'BOOKING_FIRST_DEPOSIT_FAILED';end if;
 oid:=r.work_order_id;pid:=r.payment_id;
 select * into strict r from public.optical_open_with_deposit_due_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(1),public.fixture_id(231),public.fixture_id(230),public.fixture_id(1),items,0,public.fixture_id(233),public.fixture_id(234),35,'cash',null,null,d);
 if r.work_order_id<>oid or r.payment_id<>pid or not r.duplicate_request then raise exception 'BOOKING_REPLAY_FAILED';end if;
 begin
  perform * from public.optical_open_with_deposit_due_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(1),public.fixture_id(231),public.fixture_id(230),public.fixture_id(1),items,0,public.fixture_id(233),public.fixture_id(235),35,'cash',null,null,d);
  raise exception 'NEW_INITIAL_PAYMENT_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_INITIAL_DEPOSIT_IDEMPOTENCY_CONFLICT' then raise;end if;end;
 begin
  perform * from public.optical_open_with_deposit_due_v1(public.fixture_id(10),public.fixture_id(11),public.fixture_id(1),public.fixture_id(231),public.fixture_id(230),public.fixture_id(1),items,0,public.fixture_id(236),public.fixture_id(237),101,'cash',null,null,d);
  raise exception 'INVALID_BOOKING_ACCEPTED';
 exception when raise_exception then if sqlerrm<>'OPTICAL_PAYMENT_AMOUNT_INVALID' then raise;end if;end;
 select * into strict r from public.optical_post_deposit_tx(public.fixture_id(10),public.fixture_id(11),oid,public.fixture_id(1),public.fixture_id(232),public.fixture_id(238),65,'cash',null,null);
 if r.paid_total<>100 or r.remaining_amount<>0 or r.duplicate_request then raise exception 'BOOKING_BALANCE_FAILED';end if;
 select * into strict r from public.optical_post_deposit_tx(public.fixture_id(10),public.fixture_id(11),oid,public.fixture_id(1),public.fixture_id(232),public.fixture_id(238),65,'cash',null,null);
 if not r.duplicate_request then raise exception 'BOOKING_BALANCE_REPLAY_FAILED';end if;
end$$;
reset role;
reset session authorization;
do $$declare r record;oid uuid;begin
 select id into strict oid from public.optical_work_orders where request_id=public.fixture_id(233) and paid_total=100 and due_at is not null;
 if (select count(*) from public.optical_work_order_lines where work_order_id=oid)<>1
 or (select count(*) from public.optical_stock_reservations where work_order_id=oid)<>1
 or (select reserved from public.optical_stock_bins where id=public.fixture_id(40))<>1
 or (select count(*) from public.optical_payment_ledger where work_order_id=oid)<>2
 or exists(select 1 from public.optical_work_orders where request_id=public.fixture_id(236))
 then raise exception 'BOOKING_LEDGER_INVARIANT_FAILED';end if;
 select * into strict r from app.optical_shift_settlement_v1(public.fixture_id(231),public.fixture_id(10),public.fixture_id(11));
 if r.optical_cash<>35 or r.drawer_expected<>45 then raise exception 'BOOKING_FIRST_SHIFT_FAILED';end if;
 select * into strict r from app.optical_shift_settlement_v1(public.fixture_id(232),public.fixture_id(10),public.fixture_id(11));
 if r.optical_cash<>65 or r.drawer_expected<>75 then raise exception 'BOOKING_BALANCE_SHIFT_FAILED';end if;
 update public.shifts set status='closed',expected_cash=45,actual_cash=45,closing_cash=45 where id=public.fixture_id(231);
 update public.shifts set status='closed',expected_cash=75,actual_cash=75,closing_cash=75 where id=public.fixture_id(232);
 if not exists(select 1 from public.optical_work_orders where id=oid and status='received' and paid_total=100) then raise exception 'BOOKING_LOST_ON_CLOSE';end if;
end$$;
select 'PASS: booking with deposit and date, original UUID replay, altered initial tender rejected, invalid reservation rolled back, balance in another shift and both shifts settled' as result;
