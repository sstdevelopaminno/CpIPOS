-- Candidate financial invariants on synthetic rows.
do $$
declare v record; n integer;
begin
 if not public.optical_atomic_settlement_ready_v1() then raise exception 'readiness guard missing'; end if;
 if has_function_privilege('anon','public.optical_atomic_settlement_ready_v1()','execute')
 or not has_function_privilege('service_role','public.optical_atomic_settlement_ready_v1()','execute')
 then raise exception 'unexpected readiness RPC privilege'; end if;
 if has_function_privilege('anon','app.optical_shift_settlement_v1(uuid,uuid,uuid)','execute')
 or has_function_privilege('authenticated','app.optical_lock_shift_write_v1(uuid,uuid,uuid)','execute')
 or has_function_privilege('anon','public.optical_auto_close_daily_shifts_v2(integer)','execute')
 then raise exception 'unexpected RPC privilege'; end if;
 select * into strict v from app.optical_shift_settlement_v1(app.fixture_id(102),app.fixture_id(1),app.fixture_id(112));
 if (v.legacy_cash,v.legacy_transfer,v.optical_cash,v.optical_transfer,v.drawer_expected)
 is distinct from (60::numeric,40::numeric,20::numeric,0::numeric,90::numeric)
 then raise exception 'split tender / deposit reconciliation wrong: %',v; end if;
 for n in 103..107 loop
  begin
   perform * from app.optical_shift_settlement_v1(app.fixture_id(n),app.fixture_id(1),app.fixture_id(10+n));
   raise exception 'TEST_EXPECTED_BLOCKER';
  exception when raise_exception then
   if sqlerrm not like 'OPTICAL_SETTLEMENT_%' then raise; end if;
  end;
 end loop;
 begin
  update public.shifts set status='closed',expected_cash=10,actual_cash=10,closing_cash=10 where id=app.fixture_id(102);
  raise exception 'TEST_EXPECTED_STALE_TOTAL_BLOCKER';
 exception when raise_exception then
  if sqlerrm<>'OPTICAL_SETTLEMENT_MANUAL_TOTAL_CHANGED' then raise; end if;
 end;
 update public.shifts set status='closed',expected_cash=90,actual_cash=90,closing_cash=90 where id=app.fixture_id(102);
 if (select status from public.shifts where id=app.fixture_id(102))<>'closed' then raise exception 'manual close failed'; end if;
 -- Shared API post-RPC snapshot must preserve the first completion time,
 -- even after close, without changing the immutable amount.
 update public.orders set cash_received=60,change_amount=0,
  payment_completed_at='2020-01-02 01:00+00',payment_completed_by=app.fixture_id(888)
 where id=app.fixture_id(302);
 if not exists(select 1 from public.orders where id=app.fixture_id(302)
   and payment_completed_at='2020-01-01 03:00+00' and payment_completed_by is null
   and paid_total=100 and cash_received=60 and change_amount=0)
 then raise exception 'Optical snapshot changed financial timestamp or did not save'; end if;
 begin
  update public.orders set paid_total=101,payment_completed_at=now() where id=app.fixture_id(302);
  raise exception 'TEST_EXPECTED_FINANCIAL_MUTATION_BLOCKER';
 exception when check_violation then
  if sqlerrm<>'OPTICAL_SHIFT_NOT_ACTIVE' then raise; end if;
 end;
 -- Block standalone identity changes and financial breakdown mutations.
 begin
  update public.shifts set metadata=metadata-'business_shift_mode' where id=app.fixture_id(102);
  raise exception 'TEST_EXPECTED_IDENTITY_BLOCKER';
 exception when raise_exception then
  if sqlerrm<>'OPTICAL_SETTLEMENT_SHIFT_IDENTITY_CHANGED' then raise; end if;
 end;
 begin
  update public.shifts set status='open' where id=app.fixture_id(102);
  raise exception 'TEST_EXPECTED_REOPEN_BLOCKER';
 exception when raise_exception then
  if sqlerrm<>'OPTICAL_SETTLEMENT_SHIFT_REOPEN_FORBIDDEN' then raise; end if;
 end;
 begin
  update public.orders set subtotal=subtotal+10 where id=app.fixture_id(302);
  raise exception 'TEST_EXPECTED_BREAKDOWN_BLOCKER';
 exception when check_violation then
  if sqlerrm<>'OPTICAL_SHIFT_NOT_ACTIVE' then raise; end if;
 end;
 -- Legitimate nonfinancial post-payment linkage is not a new financial event.
 update public.payments set shift_id=app.fixture_id(102),metadata='{"source":"test"}' where id=app.fixture_id(401);
 begin
  update public.payments set amount=61 where id=app.fixture_id(401);
  raise exception 'TEST_EXPECTED_POST_CLOSE_BLOCKER';
 exception when check_violation then
  if sqlerrm<>'OPTICAL_SHIFT_NOT_ACTIVE' then raise; end if;
 end;
 -- Worker must skip each malformed or unsettled old shift, not abort batch.
 -- Reserved shifts 108..110 have queued fixture orders, so the scheduler
 -- must leave them open without altering their persisted business identity.
 perform * from public.optical_auto_close_daily_shifts_v2(20);
 if (select status from public.shifts where id=app.fixture_id(101))<>'closed'
 or (select count(*) from public.shifts where id in (app.fixture_id(103),app.fixture_id(104),app.fixture_id(105),app.fixture_id(106),app.fixture_id(107)) and status='open')<>5
 then raise exception 'scheduler skip/close behavior wrong'; end if;
 if (select expected_cash from public.optical_shift_auto_close_events where shift_id=app.fixture_id(101))<>10
 or (select actual_cash from public.shifts where id=app.fixture_id(101)) is not null
 then raise exception 'scheduler invented cash'; end if;
 -- Explicit binding from a standard order to Optical shift is not valid.
 insert into public.orders(id,tenant_id,branch_id,shift_id,created_at,total_amount,grand_total)
 values(app.fixture_id(801),app.fixture_id(2),app.fixture_id(211),app.fixture_id(201),'2020-01-01 03:00+00',20,20);
 begin
  insert into public.payments(id,tenant_id,branch_id,order_id,shift_id,method,amount,created_at,received_at)
  values(app.fixture_id(802),app.fixture_id(2),app.fixture_id(211),app.fixture_id(801),app.fixture_id(109),'cash',20,'2020-01-01 03:00+00','2020-01-01 03:00+00');
  raise exception 'TEST_EXPECTED_EXPLICIT_SHIFT_BLOCKER';
 exception when insufficient_privilege then
  if sqlerrm<>'OPTICAL_SHIFT_SCOPE_MISMATCH' then raise; end if;
 end;
 -- Same tenant/branch but different order shift must also be rejected.
 insert into public.shifts(id,tenant_id,branch_id,opened_at,opening_cash)
 values(app.fixture_id(210),app.fixture_id(1),app.fixture_id(119),'2020-01-01 01:00+00',10);
 insert into public.orders(id,tenant_id,branch_id,shift_id,created_at,total_amount,grand_total)
 values(app.fixture_id(803),app.fixture_id(1),app.fixture_id(119),app.fixture_id(210),'2020-01-01 03:00+00',20,20);
 begin
  insert into public.payments(id,tenant_id,branch_id,order_id,shift_id,method,amount,created_at,received_at)
  values(app.fixture_id(804),app.fixture_id(1),app.fixture_id(119),app.fixture_id(803),app.fixture_id(109),'cash',20,'2020-01-01 03:00+00','2020-01-01 03:00+00');
  raise exception 'TEST_EXPECTED_SAME_SCOPE_EXPLICIT_SHIFT_BLOCKER';
 exception when raise_exception then
  if sqlerrm<>'OPTICAL_PAYMENT_SHIFT_MISMATCH' then raise; end if;
 end;
 begin
  update public.orders set shift_id=app.fixture_id(109) where id=app.fixture_id(803);
  raise exception 'TEST_EXPECTED_IMPORT_BLOCKER';
 exception when raise_exception then
  if sqlerrm<>'OPTICAL_ORDER_SHIFT_IDENTITY_IMMUTABLE' then raise; end if;
 end;
 -- Main/business shift still uses existing workflow (fixture has no old trigger).
 -- Ordinary package timestamps must not be normalized by the Optical fence.
 update public.orders set status='completed',paid_total=20,payment_completed_at='2020-01-01 03:00+00'
 where id=app.fixture_id(801);
 update public.orders set payment_completed_at='2020-01-01 04:00+00' where id=app.fixture_id(801);
 if (select payment_completed_at from public.orders where id=app.fixture_id(801))<>'2020-01-01 04:00+00'::timestamptz
 then raise exception 'non Optical timestamp unexpectedly changed'; end if;
 update public.shifts set status='closed',expected_cash=999,actual_cash=123 where id=app.fixture_id(201);
 if (select status from public.shifts where id=app.fixture_id(201))<>'closed' then raise exception 'non Optical behavior changed'; end if;
end $$;
-- Synthetic queued zero-value blockers for 109/110 are legitimately cancelled.
update public.orders set status='cancelled' where id in (app.fixture_id(310),app.fixture_id(311));
