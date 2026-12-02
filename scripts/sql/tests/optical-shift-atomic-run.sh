#!/usr/bin/env bash
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGDATABASE:-}" = "optical_settlement_test"
P=(psql -X -v ON_ERROR_STOP=1)
"${P[@]}" -f scripts/sql/tests/optical-shift-atomic-fixture.sql
"${P[@]}" -f scripts/sql/optical-shift-atomic-settlement-candidate.sql
"${P[@]}" -f scripts/sql/tests/optical-shift-atomic-assertions.sql
# Two independent sessions: a payment writer locks shift 108, then settles
# the queued bill. A stale manual close must not commit the old drawer amount.
PGAPPNAME=optical_test_writer "${P[@]}" <<'SQL' &
begin;
insert into public.payments(id,tenant_id,branch_id,order_id,method,amount,created_at,received_at)
values(app.fixture_id(408),app.fixture_id(1),app.fixture_id(118),app.fixture_id(308),'cash',30,'2020-01-01 03:00+00','2020-01-01 03:00+00');
update public.orders set status='completed',paid_total=30,payment_completed_at='2020-01-01 03:00+00' where id=app.fixture_id(308);
select pg_sleep(4);
commit;
SQL
writer=$!
trap 'kill "$writer" 2>/dev/null || true' EXIT
ready=0
for attempt in {1..40}; do
  if [[ "$("${P[@]}" -Atc "select count(*) from pg_stat_activity where application_name='optical_test_writer' and wait_event='PgSleep'")" = "1" ]]; then ready=1; break; fi
  sleep 0.1
done
test "$ready" = "1"
if "${P[@]}" -c "update public.shifts set status='closed',expected_cash=10,actual_cash=10,closing_cash=10 where id=app.fixture_id(108)" > /tmp/optical_stale.log 2>&1; then
  echo 'stale close unexpectedly succeeded'; exit 1
fi
grep -q OPTICAL_SETTLEMENT_MANUAL_TOTAL_CHANGED /tmp/optical_stale.log
wait "$writer"
trap - EXIT
"${P[@]}" -c "update public.shifts set status='closed',expected_cash=40,actual_cash=40,closing_cash=40 where id=app.fixture_id(108)"
# Reverse ordering: a close holding the shift row lock prevents new writers.
PGAPPNAME=optical_test_closer "${P[@]}" <<'SQL' &
begin;
update public.shifts set status='closed',expected_cash=10,actual_cash=10,closing_cash=10 where id=app.fixture_id(109);
select pg_sleep(4);
commit;
SQL
closer=$!
trap 'kill "$closer" 2>/dev/null || true' EXIT
ready=0
for attempt in {1..40}; do
  if [[ "$("${P[@]}" -Atc "select count(*) from pg_stat_activity where application_name='optical_test_closer' and wait_event='PgSleep'")" = "1" ]]; then ready=1; break; fi
  sleep 0.1
done
test "$ready" = "1"
sql="insert into public.orders(id,tenant_id,branch_id,shift_id,created_at,total_amount,grand_total) values(app.fixture_id(309),app.fixture_id(1),app.fixture_id(119),app.fixture_id(109),'2020-01-01 03:00+00',30,30)"
if "${P[@]}" -c "$sql" > /tmp/optical_race.log 2>&1; then echo 'concurrent sale unexpectedly succeeded'; exit 1; fi
grep -q 'could not obtain lock' /tmp/optical_race.log
# Even a non-Optical order with an explicit Optical payment binding must fail.
bad="insert into public.payments(id,tenant_id,branch_id,order_id,shift_id,method,amount,created_at,received_at) values(app.fixture_id(809),app.fixture_id(2),app.fixture_id(211),app.fixture_id(801),app.fixture_id(109),'cash',20,'2020-01-01 03:00+00','2020-01-01 03:00+00')"
if "${P[@]}" -c "$bad" >/tmp/optical_wrong_binding.log 2>&1; then echo 'cross-scope explicit binding unexpectedly succeeded'; exit 1; fi
grep -q OPTICAL_SHIFT_SCOPE_MISMATCH /tmp/optical_wrong_binding.log
wait "$closer"
trap - EXIT
if "${P[@]}" -c "$sql" > /tmp/optical_closed.log 2>&1; then echo 'post-close sale unexpectedly succeeded'; exit 1; fi
grep -q OPTICAL_SHIFT_NOT_ACTIVE /tmp/optical_closed.log
# A non-Optical parent has an in-flight child payment. Rebinding that parent
# into a same-scope Optical shift is forbidden regardless of the child state.
PGAPPNAME=optical_test_import_writer "${P[@]}" <<'SQL' &
begin;
insert into public.payments(id,tenant_id,branch_id,order_id,method,amount,created_at,received_at)
values(app.fixture_id(810),app.fixture_id(1),app.fixture_id(119),app.fixture_id(803),'cash',20,'2020-01-01 03:00+00','2020-01-01 03:00+00');
select pg_sleep(4);
rollback;
SQL
writer=$!
trap 'kill "$writer" 2>/dev/null || true' EXIT
ready=0
for attempt in {1..40}; do
  if [[ "$("${P[@]}" -Atc "select count(*) from pg_stat_activity where application_name='optical_test_import_writer' and wait_event='PgSleep'")" = "1" ]]; then ready=1; break; fi
  sleep 0.1
done
test "$ready" = "1"
if "${P[@]}" -c "update public.orders set shift_id=app.fixture_id(109) where id=app.fixture_id(803)" >/tmp/optical_import.log 2>&1; then echo 'concurrent import unexpectedly succeeded'; exit 1; fi
grep -Eq 'OPTICAL_SHIFT_NOT_ACTIVE|OPTICAL_ORDER_SHIFT_IDENTITY_IMMUTABLE' /tmp/optical_import.log
wait "$writer"
trap - EXIT
"${P[@]}" -c "select 'Optical candidate concurrency tests passed'"
