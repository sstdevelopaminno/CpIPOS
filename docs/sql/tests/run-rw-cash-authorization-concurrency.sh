#!/usr/bin/env bash
# Real cash RPC vs concurrent session revocation; localhost disposable clone.
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGHOSTADDR:-127.0.0.1}" = "127.0.0.1"
test -z "${PGSERVICE:-}"
test "${PGDATABASE:-}" = "rw_warehouse_test"
PSQL=(psql -X -v ON_ERROR_STOP=1)
test "$(PGDATABASE=postgres "${PSQL[@]}" -Atc "select count(*) from pg_database where datname='rw_cash_auth_test'")" = 0
PGDATABASE=postgres "${PSQL[@]}" -c 'create database rw_cash_auth_test template rw_warehouse_test'
tmp="$(mktemp -d)"
first="";second=""
cleanup(){
 for pid in "$first" "$second"; do if [[ -n "$pid" ]];then kill "$pid" 2>/dev/null || true;wait "$pid" 2>/dev/null || true;fi;done
 PGDATABASE=postgres "${PSQL[@]}" -c 'drop database rw_cash_auth_test with (force)'
 rm -rf "$tmp"
}
trap cleanup EXIT
export PGDATABASE=rw_cash_auth_test
# Mark only the fresh clone after the local connection and absence checks.
"${PSQL[@]}" -c "comment on database rw_cash_auth_test is 'rw-cash-auth-disposable-v1'"
"${PSQL[@]}" -v rw_commit_clone=1 -f docs/sql/tests/rw-checkout-cash-rpc-install-assertions.sql
wait_event(){
 local app="$1" event="$2" ready=0
 for n in {1..60};do
  if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where datname=current_database() and application_name='$app' and ($event)")" = 1 ]];then ready=1;break;fi
  sleep .03
 done
 test "$ready" = 1
}
session="00000000-0000-0000-0000-000000000992"
request="00000000-0000-0000-0000-0000000009c2"
rpc="select public.rw_checkout_cash_v1('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','$session','$request','[{\"product_id\":\"00000000-0000-0000-0000-000000000041\",\"unit\":\"carton\",\"quantity\":1,\"revision\":\"2026-12-03T06:00:00Z\"}]',3150,3500,'wholesale','00000000-0000-0000-0000-0000000009a1','2026-12-03T06:00:00Z');"
PGAPPNAME=rw_cash_revoke_first "${PSQL[@]}" -c "begin;update public.pos_sessions set revoked_at=clock_timestamp() where id='$session';select pg_sleep(2);commit;" >"$tmp/revoke" 2>&1 &
first=$!
wait_event rw_cash_revoke_first "wait_event='PgSleep'"
PGAPPNAME=rw_cash_writer_second "${PSQL[@]}" -c "$rpc" >"$tmp/writer" 2>&1 &
second=$!
wait_event rw_cash_writer_second "wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0"
wait "$first";first=""
if wait "$second";then cat "$tmp/writer";exit 1;fi
second=""
grep -q 'RW_LIVE_SESSION_DENIED' "$tmp/writer"
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_checkout_quotes where request_id='$request'")" = 0
test "$("${PSQL[@]}" -Atc "select quantity_on_hand=12 from public.ingredients where id='00000000-0000-0000-0000-000000000051'")" = t
"${PSQL[@]}" -c "update public.pos_sessions set revoked_at=null where id='$session'"
PGAPPNAME=rw_cash_writer_first "${PSQL[@]}" -c "begin;$rpc select pg_sleep(2);commit;" >"$tmp/writer-first" 2>&1 &
first=$!
wait_event rw_cash_writer_first "wait_event='PgSleep'"
PGAPPNAME=rw_cash_revoke_second "${PSQL[@]}" -c "update public.pos_sessions set revoked_at=clock_timestamp() where id='$session'" >"$tmp/revoke-second" 2>&1 &
second=$!
wait_event rw_cash_revoke_second "wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0"
wait "$first";first=""
wait "$second";second=""
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_checkout_quotes q join public.payments p on p.order_id=q.order_id and p.tenant_id=q.tenant_id and p.branch_id=q.branch_id where q.request_id='$request' and p.amount=31.50")" = 1
test "$("${PSQL[@]}" -Atc "select quantity_on_hand=6 from public.ingredients where id='00000000-0000-0000-0000-000000000051'")" = t
test "$("${PSQL[@]}" -Atc "select revoked_at is not null from public.pos_sessions where id='$session'")" = t
echo 'RW ACTUAL CASH RPC / SESSION REVOCATION CONCURRENCY PASSED'
