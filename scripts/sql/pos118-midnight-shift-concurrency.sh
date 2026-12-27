#!/usr/bin/env bash
set -euo pipefail
test "${PGHOST:-}" = 127.0.0.1
test "${PGDATABASE:-}" = pos118_midnight_test
p=(psql -X -v ON_ERROR_STOP=1)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
s=10000000-0000-4000-8000-000000000006
o=20000000-0000-4000-8000-000000000006
t=81c69db0-930a-4312-9319-80fcf61b4449
b=98845064-c288-42ad-bf7c-80185e40c90b
"${p[@]}" -c "insert into public.shifts(id,tenant_id,branch_id,device_code,status,opened_at) values('$s','$t','$b','POS-118','open',now()-interval '2 days')"
"${p[@]}" >"$tmp/writer.log" 2>&1 <<SQL &
begin;
insert into public.orders values('$o','$t','$b','$s','queued','dine_in',null);
\! touch "$tmp/writer-ready"
select pg_sleep(3);
commit;
SQL
writer=$!
for i in {1..50}; do test -e "$tmp/writer-ready" && break; sleep .1; done
test -e "$tmp/writer-ready"
test "$("${p[@]}" -Atc "select app.pos118_midnight_shift_candidate_v1()")" = 0
wait "$writer"
test "$("${p[@]}" -Atc "select status from public.shifts where id='$s'")" = open
"${p[@]}" -c "update public.orders set status='cancelled' where id='$o'"
"${p[@]}" >"$tmp/closer.log" 2>&1 <<SQL &
begin;
select app.pos118_midnight_shift_candidate_v1();
\! touch "$tmp/close-ready"
select pg_sleep(3);
commit;
SQL
closer=$!
for i in {1..50}; do test -e "$tmp/close-ready" && break; sleep .1; done
test -e "$tmp/close-ready"
if "${p[@]}" >"$tmp/late.log" 2>&1 -c "insert into public.orders values(gen_random_uuid(),'$t','$b','$s','queued','dine_in',null)"; then cat "$tmp/late.log"; exit 1; fi
wait "$closer"
grep -q POS118_MIDNIGHT_SHIFT_CLOSED "$tmp/late.log"
test "$("${p[@]}" -Atc "select status from public.shifts where id='$s'")" = closed
test "$("${p[@]}" -Atc "select count(*) from public.orders where shift_id='$s'")" = 1
echo 'POS118_BOTH_CONCURRENT_CLOSE_ORDER_DIRECTIONS_PASS'

# The new correction transaction must hold the same advisory fence for its
# entire lifetime, so a worker cannot close while replacement tender is uncommitted.
s=10000000-0000-4000-8000-000000000008
o=20000000-0000-4000-8000-000000000008
actor=00000000-0000-4000-8000-000000000001
"${p[@]}" -c "insert into public.shifts(id,tenant_id,branch_id,device_code,status,opened_at) values('$s','$t','$b','POS-118','open',now()-interval '2 days'); insert into public.orders(id,tenant_id,branch_id,shift_id,status,order_type) values('$o','$t','$b','$s','completed','dine_in'); insert into public.payments(tenant_id,branch_id,order_id,shift_id,received_by,created_at) values('$t','$b','$o','$s','$actor',now()-interval '2 days');"
"${p[@]}" >"$tmp/edit.log" 2>&1 <<SQL &
begin;
set local role service_role;
select public.pos118_edit_sales_record_tx_v1('$o','$s','$actor',null,'paid','bank_transfer','concurrent correction');
\! touch "$tmp/edit-ready"
select pg_sleep(3);
commit;
SQL
editor=$!
for i in {1..50}; do test -e "$tmp/edit-ready" && break; sleep .1; done
test -e "$tmp/edit-ready"
test "$("${p[@]}" -Atc "select app.pos118_midnight_shift_candidate_v1()")" = 0
wait "$editor"
test "$("${p[@]}" -Atc "select status from public.shifts where id='$s'")" = open
test "$("${p[@]}" -Atc "select count(*) from public.payments where order_id='$o' and method='bank_transfer'")" = 1
echo 'POS118_ATOMIC_SALES_EDIT_CONCURRENT_WORKER_PASS'
