#!/usr/bin/env bash
# Run only against GitHub Actions' disposable PostgreSQL service.
set -euo pipefail
test "${PGDATABASE:-}" = optical_mixed_ledger_test
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tenant=10000000-0000-4000-8000-000000000001
branch=20000000-0000-4000-8000-000000000001
shift=30000000-0000-4000-8000-000000000003
order=50000000-0000-4000-8000-000000000021
work=60000000-0000-4000-8000-000000000001
psql -X -v ON_ERROR_STOP=1 <<SQL
INSERT INTO public.shifts VALUES('$shift','$tenant','$branch','open','{"business_shift_mode":"optical_daily","optical_currency":"LAK","optical_timezone":"Asia/Vientiane"}',0,NULL,NULL,date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Vientiane') AT TIME ZONE 'Asia/Vientiane');
SQL
# Capture preflight before a concurrent writer obtains SHARE lock.
snapshot=$(psql -XAt -v ON_ERROR_STOP=1 -c "select public.optical_shift_reconcile_v1('$tenant','$branch','$shift')")
psql -X -v ON_ERROR_STOP=1 >"$tmp/writer.log" 2>&1 <<SQL &
BEGIN;
INSERT INTO public.orders(id,tenant_id,branch_id,shift_id,status,grand_total,total_amount,paid_total,created_at,metadata) VALUES('$order','$tenant','$branch','$shift','queued',100,100,0,clock_timestamp(),'{"currency_code":"LAK"}');
\! touch "$tmp/writer-ready"
SELECT pg_sleep(3);
COMMIT;
SQL
writer=$!
for i in {1..50}; do test -e "$tmp/writer-ready" && break; sleep .1; done
test -e "$tmp/writer-ready"
if psql -X -v ON_ERROR_STOP=1 >"$tmp/close.log" 2>&1 -c "UPDATE public.shifts SET status='closed',expected_cash=0,actual_cash=0,metadata=metadata||jsonb_build_object('optical_manual_reconcile_version',1,'optical_manual_reconciliation','$snapshot'::jsonb) WHERE id='$shift'"; then cat "$tmp/close.log"; exit 1; fi
wait "$writer"
grep -q OPTICAL_RECONCILIATION_CHANGED "$tmp/close.log"
echo 'PASS writer commits first: stale close blocked'
psql -X -v ON_ERROR_STOP=1 -c "UPDATE public.orders SET status='cancelled' WHERE id='$order'"
snapshot=$(psql -XAt -v ON_ERROR_STOP=1 -c "select public.optical_shift_reconcile_v1('$tenant','$branch','$shift')")
psql -X -v ON_ERROR_STOP=1 >"$tmp/close-first.log" 2>&1 <<SQL &
BEGIN;
UPDATE public.shifts SET status='closed',expected_cash=0,actual_cash=0,metadata=metadata||jsonb_build_object('optical_manual_reconcile_version',1,'optical_manual_reconciliation','$snapshot'::jsonb) WHERE id='$shift';
\! touch "$tmp/close-ready"
SELECT pg_sleep(3);
COMMIT;
SQL
closer=$!
for i in {1..50}; do test -e "$tmp/close-ready" && break; sleep .1; done
test -e "$tmp/close-ready"
if psql -X -v ON_ERROR_STOP=1 >"$tmp/late.log" 2>&1 -c "INSERT INTO public.optical_payment_ledger VALUES(gen_random_uuid(),'$tenant','$branch','$work','$shift','LAK',1,1,'cash',clock_timestamp(),NULL,NULL)"; then cat "$tmp/late.log"; exit 1; fi
wait "$closer"
grep -q OPTICAL_SHIFT_ALREADY_CLOSED "$tmp/late.log"
test "$(psql -XAt -c "select status from public.shifts where id='$shift'")" = closed
echo 'PASS close commits first: concurrent work receipt rejected'
