#!/usr/bin/env bash
# Disposable PostgreSQL clone only. Use independent connections, never customer data.
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGHOSTADDR:-127.0.0.1}" = "127.0.0.1"
test -z "${PGSERVICE:-}"
test "${PGDATABASE:-}" = "rw_warehouse_test"
PSQL=(psql -X -v ON_ERROR_STOP=1)
test "$(PGDATABASE=postgres "${PSQL[@]}" -Atc "select count(*) from pg_database where datname='rw_cash_auth_test'")" = 0
PGDATABASE=postgres "${PSQL[@]}" -c 'create database rw_cash_auth_test template rw_warehouse_test'
tmp="$(mktemp -d)"
first=""; second=""
cleanup(){
 for pid in "$first" "$second";do if [[ -n "$pid" ]];then kill "$pid" 2>/dev/null || true;wait "$pid" 2>/dev/null || true;fi;done
 PGDATABASE=postgres "${PSQL[@]}" -c 'drop database if exists rw_cash_auth_test with (force)'
 rm -rf "$tmp"
}
trap cleanup EXIT
export PGDATABASE=rw_cash_auth_test
"${PSQL[@]}" -c "comment on database rw_cash_auth_test is 'rw-cash-auth-disposable-v1'"
"${PSQL[@]}" -v rw_commit_clone=1 -f docs/sql/tests/rw-checkout-cash-rpc-install-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-mobile-multicounter-fixture.sql
wait_event(){
 local app="$1" event="$2"
 for n in {1..60};do
  if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where datname=current_database() and application_name='$app' and ($event)")" = 1 ]];then return 0;fi
  sleep .025
 done
 cat "$tmp/"* >&2
 return 1
}
t=00000000-0000-0000-0000-000000000001
b=00000000-0000-0000-0000-000000000011
p=00000000-0000-0000-0000-000000000041
i=00000000-0000-0000-0000-000000000051
a1="'$t','$b','00000000-0000-0000-0000-000000000b11','00000000-0000-0000-0000-000000000b12'"
a2="'$t','$b','00000000-0000-0000-0000-000000000b21','00000000-0000-0000-0000-000000000b22'"
h1=00000000-0000-0000-0000-000000000b14
h2=00000000-0000-0000-0000-000000000b24
r1=00000000-0000-0000-0000-000000000b15
r2=00000000-0000-0000-0000-000000000b25
r3=00000000-0000-0000-0000-000000000b26
r4=00000000-0000-0000-0000-000000000b16
args="'[{\"product_id\":\"$p\",\"unit\":\"piece\",\"quantity\":2,\"revision\":\"2026-12-03T06:00:00Z\"}]',1840,2000,'wholesale','00000000-0000-0000-0000-0000000009a1','2026-12-03T06:00:00Z'"
reg(){ printf 'select public.rw_cash_register_intent_v1(%s,\x27%s\x27,%s);' "$1" "$2" "$args"; }
sale(){ printf 'select public.rw_checkout_cash_v1(%s,\x27%s\x27,%s);' "$1" "$2" "$args"; }
ack(){ local order; order="$("${PSQL[@]}" -Atc "select order_id from public.rw_checkout_quotes where request_id='$2'")"; "${PSQL[@]}" -c "select public.rw_cash_ack_paid_v1($1,'$2','$order',1840,2000,160)"; }
check(){ test "$("${PSQL[@]}" -Atc "$1")" = t; }
race(){
 local one="$1" two="$2" expected="${3:-success}"
 PGAPPNAME=rw_mobile_first "${PSQL[@]}" -c "begin;$one select pg_sleep(2);commit;" >"$tmp/first" 2>&1 &
 first=$!
 wait_event rw_mobile_first "wait_event='PgSleep'"
 PGAPPNAME=rw_mobile_second "${PSQL[@]}" -c "$two" >"$tmp/second" 2>&1 &
 second=$!
 wait_event rw_mobile_second "wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0"
 wait "$first" || { cat "$tmp/first";return 1; }; first=""
 if [[ "$expected" = success ]];then wait "$second" || { cat "$tmp/second";return 1; }
 else if wait "$second";then cat "$tmp/second";return 1;fi;grep -q "$expected" "$tmp/second";fi
 second=""
}
# Both devices independently register, then contend for the same SKU.
"${PSQL[@]}" -c "$(reg "$a1" "$r1")$(reg "$a2" "$r2")"
race "$(sale "$a1" "$r1")" "$(sale "$a2" "$r2")"
check "select quantity_on_hand=6 and avg_unit_cost=2 from public.ingredients where id='$i'"
check "select count(*)=2 from public.rw_checkout_quotes q join public.payments pay on pay.order_id=q.order_id where q.request_id in ('$r1','$r2') and pay.amount=18.40 and pay.status='paid'"
check "select count(*)=2 from public.stock_movements m join public.rw_checkout_quotes q on q.order_id=m.ref_id where q.request_id in ('$r1','$r2') and m.quantity_delta=-2 and m.movement_type='sale_deduction'"
# A receipt cannot be closed before pending payment acknowledgement.
if "${PSQL[@]}" -c "select public.rw_mobile_atomic_close_v1($a1,11840)" >"$tmp/denied" 2>&1;then exit 1;fi
grep -q RW_MOBILE_SHIFT_PENDING_INTENT "$tmp/denied"
ack "$a1" "$r1"
ack "$a2" "$r2"
# Main counter uses its ordinary writer while mobile handles the same stock.
"${PSQL[@]}" -c "$(reg "$a2" "$r3")"
main_sql="do \$main\$ declare o uuid;begin select order_id into strict o from public.create_pos_order_tx('$t','$b','00000000-0000-0000-0000-000000000991','00000000-0000-0000-0000-000000000031','takeaway','pos',null,null,null,null,9.30,0,0,p_items=>'[{\"product_id\":\"$p\",\"quantity\":1,\"unit_price\":9.30}]',p_request_id=>'mobile-race-main');perform public.complete_pos_payment_tx('$t','$b',o,'00000000-0000-0000-0000-000000000031','[{\"method\":\"cash\",\"amount\":9.30}]','mobile-race-main-payment');end \$main\$;"
race "$(sale "$a2" "$r3")" "$main_sql"
check "select quantity_on_hand=3 and avg_unit_cost=2 from public.ingredients where id='$i'"
check "select count(*)=1 from public.orders o join public.payments pay on pay.order_id=o.id where o.request_id='mobile-race-main' and o.status='completed' and pay.amount=9.30"
ack "$a2" "$r3"
# A cash discrepancy cannot mutate shift/session. Correct close wins against registration.
check "select public.rw_mobile_close_receipt_v1($a1,'$h1') @> '{\"status\":\"unknown\",\"readOnly\":true}'"
if "${PSQL[@]}" -c "select public.rw_mobile_atomic_close_v1($a1,11839)" >"$tmp/denied" 2>&1;then exit 1;fi
grep -q RW_MOBILE_CLOSE_CASH_MISMATCH "$tmp/denied"
race "select public.rw_mobile_atomic_close_v1($a1,11840);" "$(reg "$a1" "$r4")" RW_RECONCILE_SCOPE_DENIED
check "select count(*)=1 from public.shifts where id='$h1' and status='closed' and actual_cash=118.40 and closing_cash=118.40"
check "select shift_id is null from public.pos_sessions where id='00000000-0000-0000-0000-000000000b12'"
check "select count(*)=1 from app.rw_mobile_close_receipt_rehearsal where shift_id='$h1' and evidence @> '{\"saleCount\":1,\"cashSalesMinor\":1840}'"
check "select count(*)=0 from public.rw_cash_intents_v1 where request_id='$r4'"
check "select status='open' from public.shifts where id='$h2'"
check "select app.rw_mobile_shift_reconcile_rehearsal($a2,13680) @> '{\"saleCount\":2,\"cashMatches\":true}'"
check "select status='open' from public.shifts where id='00000000-0000-0000-0000-000000000991'"
check "select not has_function_privilege('service_role','app.rw_mobile_atomic_close_rehearsal(uuid,uuid,uuid,uuid,bigint)','execute')"
check "select not has_function_privilege('service_role','public.rw_mobile_atomic_close_v1(uuid,uuid,uuid,uuid,bigint)','execute')"
# Independent requests recover the same immutable receipt after session unbinding.
receipt="select public.rw_mobile_close_receipt_v1($a1,'$h1')"
check "$receipt @> '{\"status\":\"closed\",\"closed\":true,\"readOnly\":true,\"actualMinor\":11840,\"expectedMinor\":11840,\"saleCount\":1}'"
test "$("${PSQL[@]}" -Atc "$receipt")" = "$("${PSQL[@]}" -Atc "$receipt")"
if "${PSQL[@]}" -c "select public.rw_mobile_close_receipt_v1($a2,'$h1')" >"$tmp/denied" 2>&1;then exit 1;fi
grep -q RW_MOBILE_RECEIPT_SCOPE_DENIED "$tmp/denied"
if "${PSQL[@]}" -c "begin;update public.pos_sessions set revoked_at=clock_timestamp() where id='00000000-0000-0000-0000-000000000b12';$receipt;rollback;" >"$tmp/denied" 2>&1;then exit 1;fi
grep -q RW_MOBILE_RECEIPT_SCOPE_DENIED "$tmp/denied"
if "${PSQL[@]}" -c "begin;update public.shifts set actual_cash=118.39 where id='$h1';$receipt;rollback;" >"$tmp/denied" 2>&1;then exit 1;fi
grep -q RW_MOBILE_RECEIPT_EVIDENCE_CONFLICT "$tmp/denied"
check "select not has_function_privilege('service_role','public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid)','execute') and not has_function_privilege('authenticated','public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid)','execute') and not has_function_privilege('anon','public.rw_mobile_close_receipt_v1(uuid,uuid,uuid,uuid,uuid)','execute')"
check "select count(*)=1 from app.rw_mobile_close_receipt_rehearsal where shift_id='$h1'"
check "select quantity_on_hand=3 and avg_unit_cost=2 from public.ingredients where id='$i'"
echo 'RW MOBILE LOST CLOSE RESPONSE / EXACT RECEIPT / CROSS-DEVICE DENIAL (DISPOSABLE CLONE) PASSED'
echo 'RW MOBILE TWO DEVICES / MAIN COUNTER / ATOMIC CLOSE VS NEW INTENT PASSED (DISPOSABLE CLONE)'
