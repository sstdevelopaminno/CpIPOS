#!/usr/bin/env bash
set -euo pipefail
# Refuse any connection other than the exact disposable CI database.
[[ "${PGHOST:-}" == "127.0.0.1" && "${PGDATABASE:-}" == "pos118_notice_test" && "${PGUSER:-}" == "postgres" ]] || { echo "Synthetic test database required"; exit 1; }
cd "$(dirname "$0")/../../.."
psql -X -v ON_ERROR_STOP=1 -f docs/sql/tests/pos118-verified-notice-fixture.sql
psql -X -v ON_ERROR_STOP=1 -f docs/sql/candidates/pos118_verified_payment_notice_enqueue.sql
psql -X -v ON_ERROR_STOP=1 -f docs/sql/tests/pos118-verified-notice-checks.sql
# Two independent transactions contend for one order; one insert, one reuse.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
psql -X -v ON_ERROR_STOP=1 -Atc 'set role service_role; select job_id,reused from public.fixture_notice_call(11)' > "$tmp/a" &
a=$!
psql -X -v ON_ERROR_STOP=1 -Atc 'set role service_role; select job_id,reused from public.fixture_notice_call(11)' > "$tmp/b" &
b=$!
wait "$a"; wait "$b"
[[ "$(grep -Ec '^[0-9a-f-]+\|[tf]$' "$tmp/a" "$tmp/b" | awk -F: '{n+=$NF} END {print n}')" == "2" ]]
[[ "$(grep -Eh '^[0-9a-f-]+\|[tf]$' "$tmp/a" "$tmp/b" | cut -d'|' -f1 | sort -u | wc -l)" -eq 1 ]]
[[ "$(grep -Eh '^[0-9a-f-]+\|[tf]$' "$tmp/a" "$tmp/b" | cut -d'|' -f2 | sort | paste -sd, -)" == "f,t" ]]
[[ "$(psql -X -Atc "select count(*) from public.print_jobs where order_id='10000000-0000-4000-8000-000000000011'")" == "1" ]]
echo "PASS: concurrent duplicate cannot enqueue twice"
# Payment holds the parent row lock. A concurrent notice must wait and then see
# the committed payment; it must never insert a stale new job.
PGAPPNAME=pos118-fixture-payment psql -X -v ON_ERROR_STOP=1 -c "begin; select id from public.orders where id='10000000-0000-4000-8000-000000000012' for update; select pg_sleep(1.0); update public.orders set status='completed',paid_total=100.25,payment_completed_at=now() where id='10000000-0000-4000-8000-000000000012'; commit;" > "$tmp/payment" &
pay=$!
ready=false
for _ in {1..40}; do
  if [[ "$(psql -X -Atc "select count(*) from pg_stat_activity where application_name='pos118-fixture-payment' and wait_event='PgSleep'")" == "1" ]]; then
    ready=true; break
  fi
  sleep 0.05
done
[[ "$ready" == true ]] || { wait "$pay"; echo "Payment lock fixture failed to synchronize"; exit 1; }
if psql -X -v ON_ERROR_STOP=1 -c 'set role service_role; select * from public.fixture_notice_call(12)' > "$tmp/notice" 2>&1; then
  echo "Notice unexpectedly accepted during payment"; wait "$pay"; exit 1
fi
wait "$pay"
grep -q 'pos118_notice_snapshot_changed' "$tmp/notice"
[[ "$(psql -X -Atc "select count(*) from public.print_jobs where order_id='10000000-0000-4000-8000-000000000012'")" == "0" ]]
echo "PASS: committed payment wins against locked notice enqueue"

# Same disposable DB: QR lifecycle and native version guard.
psql -X -v ON_ERROR_STOP=1 -f docs/sql/candidates/pos118_table_qr_enqueue.sql
psql -X -v ON_ERROR_STOP=1 -f docs/sql/tests/pos118-table-qr-checks.sql
psql -X -v ON_ERROR_STOP=1 -Atc 'set role service_role; select job_id,reused from public.fixture_qr_call(4)' > "$tmp/qr-a" &
a=$!
psql -X -v ON_ERROR_STOP=1 -Atc 'set role service_role; select job_id,reused from public.fixture_qr_call(4)' > "$tmp/qr-b" &
b=$!
wait "$a"; wait "$b"
[[ "$(grep -Eh '^[0-9a-f-]+\|[tf]$' "$tmp/qr-a" "$tmp/qr-b" | cut -d'|' -f1 | sort -u | wc -l)" == "1" ]]
[[ "$(grep -Eh '^[0-9a-f-]+\|[tf]$' "$tmp/qr-a" "$tmp/qr-b" | cut -d'|' -f2 | sort | paste -sd, -)" == "f,t" ]]
echo "PASS: concurrent QR requests created one durable job"
PGAPPNAME=pos118-fixture-close psql -X -v ON_ERROR_STOP=1 -c "begin; select id from public.table_bill_sessions where id='31000000-0000-4000-8000-000000000005' for update; select pg_sleep(1.0); update public.table_bill_sessions set status='closed',closed_at=now() where id='31000000-0000-4000-8000-000000000005'; commit;" > "$tmp/close" &
close_pid=$!
ready=false
for _ in {1..40}; do
  if [[ "$(psql -X -Atc "select count(*) from pg_stat_activity where application_name='pos118-fixture-close' and wait_event='PgSleep'")" == "1" ]]; then ready=true; break; fi
  sleep .05
done
[[ "$ready" == true ]] || { wait "$close_pid"; exit 1; }
if psql -X -v ON_ERROR_STOP=1 -c 'set role service_role; select * from public.fixture_qr_call(5)' > "$tmp/qr-close" 2>&1; then
  echo "QR accepted after close"; wait "$close_pid"; exit 1
fi
wait "$close_pid"
grep -q 'pos118_qr_table_not_open' "$tmp/qr-close"
[[ "$(psql -X -Atc "select count(*) from public.print_jobs where idempotency_key='pos118-table-qr:32000000-0000-4000-8000-000000000005'")" == "0" ]]
echo "PASS: committed table closure wins against locked QR enqueue"

psql -X -v ON_ERROR_STOP=1 -f docs/sql/tests/pos118-verified-notice-delivery-checks.sql
# A payment transaction on a queued notice must prevent the guarded lease.
PGAPPNAME=pos118-fixture-queued-payment psql -X -v ON_ERROR_STOP=1 -c "begin; select id from public.orders where id='10000000-0000-4000-8000-000000000019' for update; select pg_sleep(1.0); update public.orders set status='completed',paid_total=100.25,payment_completed_at=now() where id='10000000-0000-4000-8000-000000000019'; commit;" > "$tmp/queued-payment" &
pay=$!
ready=false
for _ in {1..40}; do
  if [[ "$(psql -X -Atc "select count(*) from pg_stat_activity where application_name='pos118-fixture-queued-payment' and wait_event='PgSleep'")" == "1" ]]; then ready=true; break; fi
  sleep .05
done
[[ "$ready" == true ]] || { wait "$pay"; exit 1; }
psql -X -v ON_ERROR_STOP=1 -Atc "set role service_role; select count(*) from public.claim_pos118_guarded_print_jobs_v2('81c69db0-930a-4312-9319-80fcf61b4449','98845064-c288-42ad-bf7c-80185e40c90b','70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd',array['02ee72c8-083f-4c6c-a101-2acddd6b5a5a'::uuid],10,45)" > "$tmp/guarded-claim"
wait "$pay"
[[ "$(tail -n1 "$tmp/guarded-claim")" == "0" ]]
[[ "$(psql -X -Atc "select count(*) from public.print_job_attempts a join public.print_jobs j on j.id=a.print_job_id where j.order_id='10000000-0000-4000-8000-000000000019'")" == "0" ]]
echo "PASS: payment in flight cannot lease queued notice"
