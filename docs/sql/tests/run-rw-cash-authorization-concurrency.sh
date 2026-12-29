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
first="";second="";third=""
snapshot_owned=0
cleanup(){
 for pid in "$first" "$second" "$third"; do if [[ -n "$pid" ]];then kill "$pid" 2>/dev/null || true;wait "$pid" 2>/dev/null || true;fi;done
 PGDATABASE=postgres "${PSQL[@]}" -c 'drop database if exists rw_cash_auth_test with (force)'
 if [[ "$snapshot_owned" = 1 ]];then PGDATABASE=postgres "${PSQL[@]}" -c 'drop database rw_fiscal_race_template with (force)';fi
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

# Existing authorization race finished. Re-enable only the synthetic session.
"${PSQL[@]}" -c "update public.pos_sessions set revoked_at=null where id='$session'"

# Production catalog audit (2026-12-04): the historical approve_paid_subscription
# is disabled. settle_subscription_payment takes tenants FOR UPDATE before
# lifecycle and contract. Exercise that shared-row lock prefix in both
# orderings against the actual dormant cash RPC replay. This is NOT a call to
# the full settlement function; billing requests, receipts and triggers need
# a separate production-parity fixture before activation.
tenant="00000000-0000-0000-0000-000000000001"
settlement_locks="select 1 from public.tenants where id='$tenant' for update; select 1 from public.tenant_data_lifecycle where tenant_id='$tenant' for update; select 1 from public.tenant_subscription_contracts where tenant_id='$tenant' and status='active' for update;"
PGAPPNAME=rw_settlement_lock_first "${PSQL[@]}" -c "set statement_timeout='8s';begin;$settlement_locks select pg_sleep(2);commit;" >"$tmp/settlement-lock-first" 2>&1 &
first=$!
wait_event rw_settlement_lock_first "wait_event='PgSleep'"
PGAPPNAME=rw_cash_after_settlement_lock "${PSQL[@]}" -c "set statement_timeout='8s';$rpc" >"$tmp/cash-after-settlement-lock" 2>&1 &
second=$!
wait_event rw_cash_after_settlement_lock "wait_event_type='Lock' and exists(select 1 from pg_stat_activity blocker where blocker.application_name='rw_settlement_lock_first' and blocker.pid=any(pg_blocking_pids(pg_stat_activity.pid)))"
wait "$first";first=""
wait "$second";second=""
grep -q '"duplicate": true' "$tmp/cash-after-settlement-lock"

PGAPPNAME=rw_cash_before_settlement_lock "${PSQL[@]}" -c "set statement_timeout='8s';begin;$rpc select pg_sleep(2);commit;" >"$tmp/cash-before-settlement-lock" 2>&1 &
first=$!
wait_event rw_cash_before_settlement_lock "wait_event='PgSleep'"
PGAPPNAME=rw_settlement_lock_second "${PSQL[@]}" -c "set statement_timeout='8s';begin;$settlement_locks commit;" >"$tmp/settlement-lock-second" 2>&1 &
second=$!
wait_event rw_settlement_lock_second "wait_event_type='Lock' and exists(select 1 from pg_stat_activity blocker where blocker.application_name='rw_cash_before_settlement_lock' and blocker.pid=any(pg_blocking_pids(pg_stat_activity.pid)))"
wait "$first";first=""
wait "$second";second=""
grep -q '"duplicate": true' "$tmp/cash-before-settlement-lock"
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_checkout_quotes q join public.payments p on p.order_id=q.order_id and p.tenant_id=q.tenant_id and p.branch_id=q.branch_id where q.request_id='$request' and p.status='paid' and p.amount=31.50")" = 1
test "$("${PSQL[@]}" -Atc "select quantity_on_hand=6 from public.ingredients where id='00000000-0000-0000-0000-000000000051'")" = t
echo 'RW CASH REPLAY / SETTLEMENT TENANT LOCK PREFIX BOTH ORDERINGS PASSED (SYNTHETIC PREFIX ONLY)'

# Install rehearsal SQL in the marked clone only (not tracked migrations).
"${PSQL[@]}" -f docs/sql/rw-cash-intent-reconciliation-fence-rehearsal.sql
scope="'00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','$session'"
cancel_req="00000000-0000-0000-0000-0000000009e1"
paid_req="00000000-0000-0000-0000-0000000009e2"
register(){ local id="$1"; local statement="${rpc//$request/$id}"; statement="${statement/rw_checkout_cash_v1/rw_cash_register_intent_v1}"; "${PSQL[@]}" -c "$statement"; }
cancel_sql(){ printf "select public.rw_cash_cancel_uncommitted_v1(%s,'%s','Fixture cash checked','not_received');" "$scope" "$1"; }
# Registration is itself a durable write and must serialize with session revocation.
register_stmt="${rpc//$request/$cancel_req}"
register_stmt="${register_stmt/rw_checkout_cash_v1/rw_cash_register_intent_v1}"
PGAPPNAME=rw_register_revoke_first "${PSQL[@]}" -c "begin;update public.pos_sessions set revoked_at=clock_timestamp() where id='$session';select pg_sleep(2);commit;" >"$tmp/register-revoke-first" 2>&1 &
first=$!
wait_event rw_register_revoke_first "wait_event='PgSleep'"
PGAPPNAME=rw_register_after_revoke "${PSQL[@]}" -c "$register_stmt" >"$tmp/register-after-revoke" 2>&1 &
second=$!
wait_event rw_register_after_revoke "wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0"
wait "$first";first=""
if wait "$second";then cat "$tmp/register-after-revoke";exit 1;fi
second=""
grep -q 'RW_RECONCILE_SCOPE_DENIED' "$tmp/register-after-revoke"
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_cash_intents_v1 where request_id='$cancel_req'")" = 0
"${PSQL[@]}" -c "update public.pos_sessions set revoked_at=null where id='$session'"
PGAPPNAME=rw_register_first "${PSQL[@]}" -c "begin;$register_stmt select pg_sleep(2);commit;" >"$tmp/register-first" 2>&1 &
first=$!
wait_event rw_register_first "wait_event='PgSleep'"
PGAPPNAME=rw_revoke_after_register "${PSQL[@]}" -c "update public.pos_sessions set revoked_at=clock_timestamp() where id='$session'" >"$tmp/revoke-after-register" 2>&1 &
second=$!
wait_event rw_revoke_after_register "wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0"
wait "$first";first=""
wait "$second";second=""
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_cash_intents_v1 where request_id='$cancel_req'")" = 1
test "$("${PSQL[@]}" -Atc "select revoked_at is not null from public.pos_sessions where id='$session'")" = t
"${PSQL[@]}" -c "update public.pos_sessions set revoked_at=null where id='$session'"
echo 'RW DURABLE INTENT REGISTRATION VS SESSION REVOCATION BOTH ORDERINGS PASSED'
PGAPPNAME=rw_cancel_first "${PSQL[@]}" -c "begin;$(cancel_sql "$cancel_req")select pg_sleep(2);commit;" >"$tmp/cancel-first" 2>&1 &
first=$!
wait_event rw_cancel_first "wait_event='PgSleep'"
PGAPPNAME=rw_writer_after_cancel "${PSQL[@]}" -c "${rpc//$request/$cancel_req}" >"$tmp/writer-after-cancel" 2>&1 &
second=$!
wait_event rw_writer_after_cancel "wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0"
wait "$first";first=""
if wait "$second";then cat "$tmp/writer-after-cancel";exit 1;fi
second=""
grep -q 'RW_LEGACY_WRITE_DENIED' "$tmp/writer-after-cancel"
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_checkout_quotes where request_id='$cancel_req'")" = 0
test "$("${PSQL[@]}" -Atc "select quantity_on_hand=6 from public.ingredients where id='00000000-0000-0000-0000-000000000051'")" = t
test "$("${PSQL[@]}" -Atc "select public.rw_cash_cancel_uncommitted_v1($scope,'$cancel_req','Fixture cash checked','not_received')->>'duplicate'")" = true
register "$paid_req"
PGAPPNAME=rw_writer_before_cancel "${PSQL[@]}" -c "begin;${rpc//$request/$paid_req} select pg_sleep(2);commit;" >"$tmp/writer-before-cancel" 2>&1 &
first=$!
wait_event rw_writer_before_cancel "wait_event='PgSleep'"
PGAPPNAME=rw_cancel_after_writer "${PSQL[@]}" -c "$(cancel_sql "$paid_req")" >"$tmp/cancel-after-writer" 2>&1 &
second=$!
wait_event rw_cancel_after_writer "wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0"
wait "$first";first=""
if wait "$second";then cat "$tmp/cancel-after-writer";exit 1;fi
second=""
grep -q 'RW_CANCEL_NOT_CONFIRMED' "$tmp/cancel-after-writer"
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_checkout_quotes q join public.payments p on p.order_id=q.order_id where q.request_id='$paid_req' and p.amount=31.50")" = 1
test "$("${PSQL[@]}" -Atc "select quantity_on_hand=0 from public.ingredients where id='00000000-0000-0000-0000-000000000051'")" = t
order_id="$("${PSQL[@]}" -Atc "select order_id from public.rw_checkout_quotes where request_id='$paid_req'")"
test "$("${PSQL[@]}" -Atc "select public.rw_cash_request_reversal_v1($scope,'$paid_req','$order_id','Fixture reversal review')->>'status'")" = reversal_review_required
test "$("${PSQL[@]}" -Atc "select public.rw_cash_request_reversal_v1($scope,'$paid_req','$order_id','Fixture reversal review')->>'duplicate'")" = true
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_cash_reversal_review_v1 where request_id='$paid_req'")" = 1
test "$("${PSQL[@]}" -Atc "select count(*) from public.payments where order_id='$order_id' and status='paid' and amount=31.50")" = 1
test "$("${PSQL[@]}" -Atc "select quantity_on_hand=0 from public.ingredients where id='00000000-0000-0000-0000-000000000051'")" = t
echo 'RW CANCELLATION VS WRITER BOTH ORDERINGS / PAID REVERSAL REVIEW PASSED'

# A proposed compensation is not a refund or a stock / finance mutation.
plan_sql="select public.rw_cash_compensation_plan_v1($scope,'$paid_req')"
test "$("${PSQL[@]}" -Atc "$plan_sql->>'status'")" = compensation_review_required
test "$("${PSQL[@]}" -Atc "$plan_sql @> '{\"refundMinor\":3150,\"originalCogsMinor\":1200,\"proposedDebitMinor\":4350,\"proposedCreditMinor\":4350,\"executionAllowed\":false,\"stockRestored\":false,\"cashRefundRecorded\":false}'::jsonb")" = t
test "$("${PSQL[@]}" -Atc "$plan_sql->>'planHash'")" = "$("${PSQL[@]}" -Atc "$plan_sql->>'planHash'")"
test "$("${PSQL[@]}" -Atc "select has_function_privilege('service_role','public.rw_cash_compensation_plan_v1(uuid,uuid,uuid,uuid,uuid)','execute')")" = f
test "$("${PSQL[@]}" -Atc "select quantity_on_hand=0 from public.ingredients where id='00000000-0000-0000-0000-000000000051'")" = t
test "$("${PSQL[@]}" -Atc "select count(*) from public.payments where order_id='$order_id' and status='paid' and amount=31.50")" = 1
echo 'RW CANONICAL COMPENSATION PLAN / NO MONEY OR STOCK MUTATION PASSED'

# Synthetic original GL seed and actual compensation in disposable clone only.
"${PSQL[@]}" -f docs/sql/rw-cash-finance-compensation-fixture.sql
"${PSQL[@]}" -f docs/sql/tests/rw-cash-finance-compensation-assertions.sql
hash="$("${PSQL[@]}" -Atc "$plan_sql->>'planHash'")"
journal="00000000-0000-0000-0000-0000000009e4"
reversal="00000000-0000-0000-0000-0000000009e3"
comp="select public.rw_cash_compensate_fixture_v1($scope,'$paid_req','$journal','$reversal','$hash','SYNTHETIC-FULL-RETURN')"
PGAPPNAME=rw_comp_first "${PSQL[@]}" -c "begin;$comp;select pg_sleep(2);commit;" >"$tmp/comp-first" 2>&1 &
first=$!
wait_event rw_comp_first "wait_event='PgSleep'"
PGAPPNAME=rw_comp_second "${PSQL[@]}" -c "$comp" >"$tmp/comp-second" 2>&1 &
second=$!
wait_event rw_comp_second "wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0"
wait "$first";first=""
wait "$second";second=""
grep -q '"duplicate": true' "$tmp/comp-second"
test "$("${PSQL[@]}" -Atc "$comp->>'duplicate'")" = true
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_cash_compensation_fixture_v1 where request_id='$paid_req'")" = 1
test "$("${PSQL[@]}" -Atc "select quantity_on_hand=6 from public.ingredients where id='00000000-0000-0000-0000-000000000051'")" = t
test "$("${PSQL[@]}" -Atc "select count(*) from public.stock_movements where ref_id='$order_id' and movement_type='sale_void_restore' and quantity_delta=6")" = 1
test "$("${PSQL[@]}" -Atc "select count(*) from public.payments where order_id='$order_id' and status='paid' and amount=31.50")" = 1
test "$("${PSQL[@]}" -Atc "select count(*) from (select account_id from public.finance_accounting_journal_lines where journal_id in ('$journal',(select reversal_journal_id from public.rw_cash_compensation_fixture_v1 where request_id='$paid_req')) group by account_id having sum(debit_minor)=sum(credit_minor)) s")" = 4
echo 'RW SYNTHETIC ORIGINAL GL / ATOMIC STOCK AND JOURNAL COMPENSATION PASSED'

# Replace only inside a rollback transaction in the marked clone. Original migration untouched.
"${PSQL[@]}" -f docs/sql/tests/rw-cash-vat-writer-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-native-promotion-checkout-assertions.sql

# Preserve the pre-settlement synthetic state for the remaining regression.
# Never reuse a pre-existing snapshot database or connect to a remote host.
test "$(PGDATABASE=postgres "${PSQL[@]}" -Atc "select count(*) from pg_database where datname='rw_fiscal_race_template'")" = 0
PGDATABASE=postgres "${PSQL[@]}" -c 'create database rw_fiscal_race_template template rw_cash_auth_test'
snapshot_owned=1
"${PSQL[@]}" -v rw_fiscal_race_seed=true -f docs/sql/tests/rw-cash-vat-writer-assertions.sql
# Opt-in export for the isolated real-Auth job only. No production connections,
# no Auth data, and no simulated approval/session rows in the exported fixture.
if [[ -n "${RW_AUTH_UAT_SEED_DUMP:-}" ]];then
 test "${GITHUB_ACTIONS:-}" = true
 test "${PGPORT:-}" = 5432
 [[ "${RW_AUTH_UAT_SEED_CONTAINER:-}" =~ ^[0-9a-f]{64}$ ]]
 test "$RW_AUTH_UAT_SEED_DUMP" = "${RUNNER_TEMP:?}/rw-auth-native-seed.sql"
 test ! -e "$RW_AUTH_UAT_SEED_DUMP"
 test "$("${PSQL[@]}" -Atc "select shobj_description(oid,'pg_database') from pg_database where datname=current_database()")" = rw-cash-auth-disposable-v1
 test "$("${PSQL[@]}" -Atc 'select count(*) from public.rw_fiscal_approval_consumption_fixture_v1')" = 0
 umask 077
 docker exec "$RW_AUTH_UAT_SEED_CONTAINER" pg_dump -U postgres -d rw_cash_auth_test --no-owner --no-privileges --schema=public --schema=app --exclude-table-data=public.rw_fiscal_approval_fixture_v1 --exclude-table-data=public.rw_fiscal_auth_session_fixture_v1 --exclude-table-data=app.rw_refund_physical_evidence_v1 > "$RW_AUTH_UAT_SEED_DUMP"
 test -s "$RW_AUTH_UAT_SEED_DUMP"
 echo 'RW NATIVE REFUND PRE-APPROVAL SYNTHETIC SCHEMA AND DATA EXPORTED (NO AUTH DATA)'
fi

authsid="00000000-0000-0000-0000-000000000b51"
vat_req="00000000-0000-0000-0000-0000000009ea"
vat_refund="00000000-0000-0000-0000-0000000009f8"
vat_journal="00000000-0000-0000-0000-0000000009f7"
vat_hash="$("${PSQL[@]}" -Atc "select draft_hash from public.rw_fiscal_approval_fixture_v1 where request_id='$vat_req'")"
[[ "$vat_hash" =~ ^[0-9a-f]{64}$ ]]
vat_rpc="select public.rw_refund_vat_fixture_v1('$tenant','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000031','$session','$vat_req','00000000-0000-0000-0000-0000000009eb','00000000-0000-0000-0000-0000000009ed','$vat_refund','00000000-0000-0000-0000-0000000009f9','$vat_journal','00000000-0000-0000-0000-000000000032','00000000-0000-0000-0000-0000000009f5','$vat_hash','SYNTHETIC-CASH-RETURN');"
# Revocation first: actual refund must wait for the session row then deny.
PGAPPNAME=rw_fiscal_revoke_first "${PSQL[@]}" -c "set statement_timeout='10s';begin;update public.rw_fiscal_auth_session_fixture_v1 set revoked_at=clock_timestamp() where id='$authsid';select pg_sleep(2);commit;" >"$tmp/fiscal-revoke-first" 2>&1 &
first=$!
wait_event rw_fiscal_revoke_first "wait_event='PgSleep'"
PGAPPNAME=rw_fiscal_refund_second "${PSQL[@]}" -c "set statement_timeout='10s';$vat_rpc" >"$tmp/fiscal-refund-second" 2>&1 &
second=$!
wait_event rw_fiscal_refund_second "wait_event_type='Lock' and exists(select 1 from pg_stat_activity blocker where blocker.application_name='rw_fiscal_revoke_first' and blocker.pid=any(pg_blocking_pids(pg_stat_activity.pid)))"
wait "$first";first=""
if wait "$second";then cat "$tmp/fiscal-refund-second";exit 1;fi
second=""
grep -q 'RW_FISCAL_INDEPENDENT_APPROVAL_REQUIRED' "$tmp/fiscal-refund-second"
test "$("${PSQL[@]}" -Atc "select not exists(select 1 from public.rw_fiscal_approval_consumption_fixture_v1 where request_id='$vat_req') and not exists(select 1 from public.rw_vat_refund_fixture_v1 where request_id='$vat_req') and not exists(select 1 from public.finance_accounting_journals where id='$vat_journal') and (select quantity_on_hand=0 from public.ingredients where id='00000000-0000-0000-0000-000000000051')")" = t

# Re-enable synthetic session only. Refund first: committed effects win;
# revocation waits for the refund transaction to release its session lock.
"${PSQL[@]}" -c "update public.rw_fiscal_auth_session_fixture_v1 set revoked_at=null where id='$authsid'"
PGAPPNAME=rw_fiscal_refund_first "${PSQL[@]}" -c "set statement_timeout='10s';begin;$vat_rpc select pg_sleep(2);commit;" >"$tmp/fiscal-refund-first" 2>&1 &
first=$!
wait_event rw_fiscal_refund_first "wait_event='PgSleep'"
PGAPPNAME=rw_fiscal_revoke_second "${PSQL[@]}" -c "set statement_timeout='10s';update public.rw_fiscal_auth_session_fixture_v1 set revoked_at=clock_timestamp() where id='$authsid'" >"$tmp/fiscal-revoke-second" 2>&1 &
second=$!
wait_event rw_fiscal_revoke_second "wait_event_type='Lock' and exists(select 1 from pg_stat_activity blocker where blocker.application_name='rw_fiscal_refund_first' and blocker.pid=any(pg_blocking_pids(pg_stat_activity.pid)))"
wait "$first";first=""
wait "$second";second=""
grep -q '"duplicate": false' "$tmp/fiscal-refund-first"
"${PSQL[@]}" -c "$vat_rpc" >"$tmp/fiscal-replay"
grep -q '"duplicate": true' "$tmp/fiscal-replay"
test "$("${PSQL[@]}" -Atc "select (select count(*) from public.rw_fiscal_approval_consumption_fixture_v1 where request_id='$vat_req' and refund_id='$vat_refund')=1 and (select count(*) from public.rw_vat_refund_fixture_v1 where request_id='$vat_req' and refund_id='$vat_refund')=1 and (select count(*) from public.finance_accounting_journals where id='$vat_journal')=1 and (select quantity_on_hand=6 from public.ingredients where id='00000000-0000-0000-0000-000000000051') and (select revoked_at is not null from public.rw_fiscal_auth_session_fixture_v1 where id='$authsid')")" = t
echo 'RW FISCAL REFUND / SESSION REVOCATION BOTH ORDERINGS / EXACT CONSUMPTION PASSED (SYNTHETIC)'

# Restore and reseed a fresh unconsumed approval for a separate three-client race.
PGDATABASE=postgres "${PSQL[@]}" -c 'drop database rw_cash_auth_test with (force)'
PGDATABASE=postgres "${PSQL[@]}" -c 'create database rw_cash_auth_test template rw_fiscal_race_template'
"${PSQL[@]}" -c "comment on database rw_cash_auth_test is 'rw-cash-auth-disposable-v1'"
"${PSQL[@]}" -v rw_fiscal_race_seed=true -f docs/sql/tests/rw-cash-vat-writer-assertions.sql
# The new draft hash includes the newly issued synthetic invoice timestamp.
new_hash="$("${PSQL[@]}" -Atc "select draft_hash from public.rw_fiscal_approval_fixture_v1 where request_id='$vat_req'")"
[[ "$new_hash" =~ ^[0-9a-f]{64}$ ]]
vat_rpc="${vat_rpc//$vat_hash/$new_hash}"
vat_hash="$new_hash"
conflicting_rpc="${vat_rpc//$vat_refund/00000000-0000-0000-0000-000000000b52}"
test "$conflicting_rpc" != "$vat_rpc"
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_fiscal_approval_consumption_fixture_v1")" = 0

PGAPPNAME=rw_fiscal_consume_first "${PSQL[@]}" -c "set statement_timeout='10s';begin;$vat_rpc select pg_sleep(3);commit;" >"$tmp/fiscal-consume-first" 2>&1 &
first=$!
wait_event rw_fiscal_consume_first "wait_event='PgSleep'"
PGAPPNAME=rw_fiscal_duplicate_second "${PSQL[@]}" -c "set statement_timeout='10s';$vat_rpc" >"$tmp/fiscal-duplicate-second" 2>&1 &
second=$!
wait_event rw_fiscal_duplicate_second "wait_event_type='Lock' and exists(select 1 from pg_stat_activity blocker where blocker.application_name='rw_fiscal_consume_first' and blocker.pid=any(pg_blocking_pids(pg_stat_activity.pid)))"
PGAPPNAME=rw_fiscal_conflict_third "${PSQL[@]}" -c "set statement_timeout='10s';$conflicting_rpc" >"$tmp/fiscal-conflict-third" 2>&1 &
third=$!
wait_event rw_fiscal_conflict_third "wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0"
wait "$first";first=""
wait "$second";second=""
if wait "$third";then cat "$tmp/fiscal-conflict-third";exit 1;fi
third=""
grep -q '"duplicate": false' "$tmp/fiscal-consume-first"
grep -q '"duplicate": true' "$tmp/fiscal-duplicate-second"
grep -q 'RW_REFUND_REPLAY_CONFLICT' "$tmp/fiscal-conflict-third"
test "$("${PSQL[@]}" -Atc "select (select count(*) from public.rw_fiscal_approval_fixture_v1 where request_id='$vat_req')=1 and (select count(*) from public.rw_fiscal_approval_consumption_fixture_v1 where request_id='$vat_req' and refund_id='$vat_refund')=1 and (select count(*) from public.rw_vat_refund_fixture_v1 where request_id='$vat_req' and refund_id='$vat_refund' and amount_minor=3371)=1 and (select count(*) from public.finance_accounting_journals where id='$vat_journal')=1 and (select quantity_on_hand=6 from public.ingredients where id='00000000-0000-0000-0000-000000000051') and (select count(*) from public.stock_movements m join public.rw_checkout_quotes q on m.ref_id=q.order_id where q.request_id='$vat_req' and m.movement_type='sale_void_restore' and m.quantity_delta=6)=1 and (select count(*) from public.payments p join public.rw_checkout_quotes q on q.order_id=p.order_id where q.request_id='$vat_req' and p.status='paid' and p.amount=33.71)=1 and (select count(*) from (select account_id from public.finance_accounting_journal_lines where journal_id in ('00000000-0000-0000-0000-0000000009f6','$vat_journal') group by account_id having sum(debit_minor)=sum(credit_minor)) z)=5")" = t
echo 'RW FISCAL APPROVAL THREE CONNECTIONS / EXACT REPLAY / CONFLICT REJECTION / SINGLE CONSUMPTION PASSED (SYNTHETIC)'

# Restore the local clone exactly to the pre-race baseline. The existing
# settlement suite must not inherit VAT fixture DDL or committed refund effects.
PGDATABASE=postgres "${PSQL[@]}" -c 'drop database rw_cash_auth_test with (force)'
PGDATABASE=postgres "${PSQL[@]}" -c 'create database rw_cash_auth_test template rw_fiscal_race_template'
"${PSQL[@]}" -c "comment on database rw_cash_auth_test is 'rw-cash-auth-disposable-v1'"
PGDATABASE=postgres "${PSQL[@]}" -c 'drop database rw_fiscal_race_template'
snapshot_owned=0


# Full captured settlement body, scoped same-package explicit-cycle path.
# Overlay is synthetic, not production trigger/constraint parity.
"${PSQL[@]}" -f docs/sql/tests/rw-subscription-settlement-body-fixture.sql
settle_one="select public.settle_subscription_payment('00000000-0000-0000-0000-000000000b11','00000000-0000-0000-0000-000000000031','SYNTHETIC-RW-SETTLEMENT-1',clock_timestamp(),100,'Fixture only');"
settle_two="select public.settle_subscription_payment('00000000-0000-0000-0000-000000000b12','00000000-0000-0000-0000-000000000031','SYNTHETIC-RW-SETTLEMENT-2',clock_timestamp(),100,'Fixture only');"
PGAPPNAME=rw_full_settlement_first "${PSQL[@]}" -c "set statement_timeout='8s';begin;$settle_one select pg_sleep(2);commit;" >"$tmp/full-settlement-first" 2>&1 &
first=$!
wait_event rw_full_settlement_first "wait_event='PgSleep'"
PGAPPNAME=rw_cash_after_full_settlement "${PSQL[@]}" -c "set statement_timeout='8s';$rpc" >"$tmp/cash-after-full-settlement" 2>&1 &
second=$!
wait_event rw_cash_after_full_settlement "wait_event_type='Lock' and exists(select 1 from pg_stat_activity blocker where blocker.application_name='rw_full_settlement_first' and blocker.pid=any(pg_blocking_pids(pg_stat_activity.pid)))"
wait "$first";first=""
wait "$second";second=""
grep -q '"already_settled": false' "$tmp/full-settlement-first"
grep -q '"duplicate": true' "$tmp/cash-after-full-settlement"

PGAPPNAME=rw_cash_before_full_settlement "${PSQL[@]}" -c "set statement_timeout='8s';begin;$rpc select pg_sleep(2);commit;" >"$tmp/cash-before-full-settlement" 2>&1 &
first=$!
wait_event rw_cash_before_full_settlement "wait_event='PgSleep'"
PGAPPNAME=rw_full_settlement_second "${PSQL[@]}" -c "set statement_timeout='8s';$settle_two" >"$tmp/full-settlement-second" 2>&1 &
second=$!
wait_event rw_full_settlement_second "wait_event_type='Lock' and exists(select 1 from pg_stat_activity blocker where blocker.application_name='rw_cash_before_full_settlement' and blocker.pid=any(pg_blocking_pids(pg_stat_activity.pid)))"
wait "$first";first=""
wait "$second";second=""
grep -q '"duplicate": true' "$tmp/cash-before-full-settlement"
grep -q '"already_settled": false' "$tmp/full-settlement-second"
test "$("${PSQL[@]}" -Atc "$settle_one" | grep -c '"already_settled": true')" = 1
test "$("${PSQL[@]}" -Atc "$settle_two" | grep -c '"already_settled": true')" = 1
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_subscription_settlements where tenant_id='$tenant' and amount_received=100")" = 2
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_subscription_receipts r join public.tenant_subscription_settlements s on s.id=r.settlement_id and s.tenant_id=r.tenant_id and s.payment_request_id=r.payment_request_id and s.billing_cycle_id=r.billing_cycle_id where r.tenant_id='$tenant' and r.amount=100")" = 2
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_billing_cycles where tenant_id='$tenant' and status='paid' and amount_paid=100")" = 2
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_subscription_payment_requests where tenant_id='$tenant' and status='approved'")" = 2
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_subscription_approval_events where tenant_id='$tenant' and to_status='approved'")" = 2
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_subscription_contracts where tenant_id='$tenant' and status='active' and metadata->'sales_modes'->>'retail_wholesale'='true'")" = 1
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_data_lifecycle l join public.tenant_subscription_contracts c on c.tenant_id=l.tenant_id and c.status='active' where l.tenant_id='$tenant' and l.subscription_expires_at=c.ended_at and not l.access_locked")" = 1
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_checkout_quotes q join public.payments p on p.order_id=q.order_id and p.tenant_id=q.tenant_id and p.branch_id=q.branch_id where q.request_id='$request' and p.status='paid' and p.amount=31.50")" = 1
test "$("${PSQL[@]}" -Atc "select quantity_on_hand=6 from public.ingredients where id='00000000-0000-0000-0000-000000000051'")" = t
echo 'RW FULL SETTLEMENT BODY / CASH REPLAY BOTH ORDERINGS PASSED (SYNTHETIC EXPLICIT CYCLE ONLY)'

# Current lifecycle trigger must refresh the actual runtime read by checkout.
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_subscription_runtime r join public.tenant_data_lifecycle l using(tenant_id) where r.tenant_id='$tenant' and r.expires_at=l.subscription_expires_at and r.lifecycle_status=l.lifecycle_status and not r.access_locked and r.payment_review_status='approved' and l.routing_version=1")" = 1
"${PSQL[@]}" <<'SQL'
do $test$
begin
 begin
  update public.tenant_subscription_settlements set amount_received=amount_received;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'immutable_subscription_financial_record' then raise;end if;end;
 begin
  delete from public.tenant_subscription_settlements;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'immutable_subscription_financial_record' then raise;end if;end;
 begin
  update public.tenant_subscription_receipts set amount=amount;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'immutable_subscription_financial_record' then raise;end if;end;
 begin
  delete from public.tenant_subscription_receipts;
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'immutable_subscription_financial_record' then raise;end if;end;
end $test$;

-- Two additional explicit synthetic cycles. These are not actual renewals.
insert into public.tenant_billing_cycles(id,tenant_id,package_id,period_start,period_end,amount_due,amount_paid,status,metadata)
select '00000000-0000-0000-0000-000000000b03',tenant_id,package_id,period_end,period_end+30,100,0,'open','{}' from public.tenant_billing_cycles where id='00000000-0000-0000-0000-000000000b02';
insert into public.tenant_billing_cycles(id,tenant_id,package_id,period_start,period_end,amount_due,amount_paid,status,metadata)
select '00000000-0000-0000-0000-000000000b04',tenant_id,package_id,period_end,period_end+30,100,0,'open','{}' from public.tenant_billing_cycles where id='00000000-0000-0000-0000-000000000b03';
insert into public.tenant_subscription_payment_requests(id,tenant_id,requested_package_id,status,metadata,request_type,currency,amount_reported)
select '00000000-0000-0000-0000-000000000b13',tenant_id,requested_package_id,'under_review',jsonb_build_object('kind','payment_notice','billing_interval','monthly','expected_amount','100.00','billing_cycle_id','00000000-0000-0000-0000-000000000b03'),'renewal','THB',100 from public.tenant_subscription_payment_requests where id='00000000-0000-0000-0000-000000000b12';
insert into public.tenant_subscription_payment_requests(id,tenant_id,requested_package_id,status,metadata,request_type,currency,amount_reported)
select '00000000-0000-0000-0000-000000000b14',tenant_id,requested_package_id,'under_review',jsonb_build_object('kind','payment_notice','billing_interval','monthly','expected_amount','100.00','billing_cycle_id','00000000-0000-0000-0000-000000000b04'),'renewal','THB',100 from public.tenant_subscription_payment_requests where id='00000000-0000-0000-0000-000000000b12';
SQL
fresh_lines='[{"product_id":"00000000-0000-0000-0000-000000000041","unit":"piece","quantity":1,"revision":"2026-12-03T06:00:00Z"}]'
fresh_id_one="00000000-0000-0000-0000-000000000b21"
fresh_id_two="00000000-0000-0000-0000-000000000b22"
fresh_args_one="$scope,'$fresh_id_one','$fresh_lines',625,700,'retail','00000000-0000-0000-0000-0000000009a1','2026-12-03T06:00:00Z'"
fresh_args_two="$scope,'$fresh_id_two','$fresh_lines',625,700,'retail','00000000-0000-0000-0000-0000000009a1','2026-12-03T06:00:00Z'"
"${PSQL[@]}" -c "select public.rw_cash_register_intent_v1($fresh_args_one);"
# A second unresolved intent on the same device must be rejected.
if "${PSQL[@]}" -c "select public.rw_cash_register_intent_v1($fresh_args_two);" >"$tmp/pending-intent" 2>&1;then cat "$tmp/pending-intent";exit 1;fi
grep -q 'RW_INTENT_PENDING' "$tmp/pending-intent"
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_cash_intents_v1 where request_id='$fresh_id_two'")" = 0
fresh_one="select public.rw_checkout_cash_v1($fresh_args_one);"
fresh_two="select public.rw_checkout_cash_v1($fresh_args_two);"
settle_three="select public.settle_subscription_payment('00000000-0000-0000-0000-000000000b13','00000000-0000-0000-0000-000000000031','SYNTHETIC-RW-SETTLEMENT-3',clock_timestamp(),100,'Fixture only');"
settle_four="select public.settle_subscription_payment('00000000-0000-0000-0000-000000000b14','00000000-0000-0000-0000-000000000031','SYNTHETIC-RW-SETTLEMENT-4',clock_timestamp(),100,'Fixture only');"
PGAPPNAME=rw_settle_before_new_sale "${PSQL[@]}" -c "set statement_timeout='8s';begin;$settle_three select pg_sleep(2);commit;" >"$tmp/settle-before-sale" 2>&1 &
first=$!
wait_event rw_settle_before_new_sale "wait_event='PgSleep'"
PGAPPNAME=rw_new_sale_after_settle "${PSQL[@]}" -c "set statement_timeout='8s';$fresh_one" >"$tmp/sale-after-settle" 2>&1 &
second=$!
wait_event rw_new_sale_after_settle "wait_event_type='Lock' and exists(select 1 from pg_stat_activity blocker where blocker.application_name='rw_settle_before_new_sale' and blocker.pid=any(pg_blocking_pids(pg_stat_activity.pid)))"
wait "$first";first=""
wait "$second";second=""
grep -q '"already_settled": false' "$tmp/settle-before-sale"
grep -q '"duplicate": false' "$tmp/sale-after-settle"
fresh_order="$("${PSQL[@]}" -Atc "select order_id from public.rw_checkout_quotes where tenant_id='$tenant' and request_id='$fresh_id_one'")"
test -n "$fresh_order"
test "$("${PSQL[@]}" -Atc "select public.rw_cash_ack_paid_v1($scope,'$fresh_id_one','$fresh_order',625,700,75)->>'status'")" = acknowledged_paid
"${PSQL[@]}" -c "select public.rw_cash_register_intent_v1($fresh_args_two);"


PGAPPNAME=rw_new_sale_before_settle "${PSQL[@]}" -c "set statement_timeout='8s';begin;$fresh_two select pg_sleep(2);commit;" >"$tmp/sale-before-settle" 2>&1 &
first=$!
wait_event rw_new_sale_before_settle "wait_event='PgSleep'"
PGAPPNAME=rw_settle_after_new_sale "${PSQL[@]}" -c "set statement_timeout='8s';$settle_four" >"$tmp/settle-after-sale" 2>&1 &
second=$!
wait_event rw_settle_after_new_sale "wait_event_type='Lock' and exists(select 1 from pg_stat_activity blocker where blocker.application_name='rw_new_sale_before_settle' and blocker.pid=any(pg_blocking_pids(pg_stat_activity.pid)))"
wait "$first";first=""
wait "$second";second=""
grep -q '"duplicate": false' "$tmp/sale-before-settle"
grep -q '"already_settled": false' "$tmp/settle-after-sale"
fresh_order="$("${PSQL[@]}" -Atc "select order_id from public.rw_checkout_quotes where tenant_id='$tenant' and request_id='$fresh_id_two'")"
test -n "$fresh_order"
test "$("${PSQL[@]}" -Atc "select public.rw_cash_ack_paid_v1($scope,'$fresh_id_two','$fresh_order',625,700,75)->>'status'")" = acknowledged_paid

test "$("${PSQL[@]}" -Atc "$fresh_one" | grep -c '"duplicate": true')" = 1
test "$("${PSQL[@]}" -Atc "$fresh_two" | grep -c '"duplicate": true')" = 1
test "$("${PSQL[@]}" -Atc "select count(*) from public.rw_checkout_quotes q join public.payments p on p.order_id=q.order_id and p.tenant_id=q.tenant_id and p.branch_id=q.branch_id where q.request_id in ('$fresh_id_one','$fresh_id_two') and p.status='paid' and p.amount=6.25")" = 2
test "$("${PSQL[@]}" -Atc "select count(*) from public.stock_movements m join public.rw_checkout_quotes q on q.order_id=m.ref_id and q.tenant_id=m.tenant_id and q.branch_id=m.branch_id where q.request_id in ('$fresh_id_one','$fresh_id_two') and m.movement_type='sale_deduction' and m.quantity_delta=-1")" = 2
test "$("${PSQL[@]}" -Atc "select quantity_on_hand=4 from public.ingredients where id='00000000-0000-0000-0000-000000000051'")" = t
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_subscription_settlements where tenant_id='$tenant' and amount_received=100")" = 4
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_subscription_receipts where tenant_id='$tenant' and amount=100")" = 4
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_billing_cycles where tenant_id='$tenant' and status='paid' and amount_paid=100")" = 4
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_subscription_approval_events where tenant_id='$tenant' and to_status='approved'")" = 4
test "$("${PSQL[@]}" -Atc "select count(*) from public.tenant_subscription_runtime r join public.tenant_data_lifecycle l using(tenant_id) join public.tenant_subscription_contracts c using(tenant_id) where r.tenant_id='$tenant' and r.expires_at=l.subscription_expires_at and c.ended_at=r.expires_at and c.status='active' and c.metadata->'sales_modes'->>'retail_wholesale'='true' and r.lifecycle_status='active' and not r.access_locked and l.routing_version=1")" = 1
echo 'RW FRESH CASH SALES / FULL SETTLEMENT WITH SELECTED PRODUCTION TRIGGERS BOTH ORDERINGS PASSED'

# Install remaining five settlement-related triggers and exact helpers only
# after the fresh-sale race. Roll back the additional overlay and test data.
"${PSQL[@]}" <<'SQL'
begin;
do $guard$ begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null
 or (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1'
 then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
end $guard$;
alter table public.subscription_packages add column if not exists quota_mode text;
alter table public.tenant_subscription_payment_requests add column if not exists provisional_access_granted_at timestamptz,add column if not exists provisional_access_revoked_at timestamptz,add column if not exists auto_check_reason text;
alter table public.tenant_subscription_settlements add column if not exists created_at timestamptz default '2000-01-01 UTC'::timestamptz;
alter table public.tenant_subscription_settlements alter column created_at set default clock_timestamp();
alter table public.tenant_billing_cycles add column if not exists created_at timestamptz default '2000-01-01 UTC'::timestamptz;
alter table public.tenant_billing_cycles alter column created_at set default clock_timestamp();
create table public.tenant_package_discounts(id uuid primary key,tenant_id uuid,package_id uuid,status text,valid_from date,valid_until date,percent numeric,title text);
create table public.tenant_subscription_receipt_annotations(receipt_id uuid primary key,tenant_id uuid,correction_note text,updated_at timestamptz,updated_by uuid,metadata jsonb);
update public.subscription_packages set quota_mode='custom' where id='00000000-0000-0000-0000-000000000021';
update public.tenant_subscription_contracts set amount_per_cycle=100 where tenant_id='00000000-0000-0000-0000-000000000001' and status='active';
-- Production source md5 a308b033485891970f408e4d06dd71cf
CREATE OR REPLACE FUNCTION app.tenant_discount_quote(p_tenant_id uuid, p_package_id uuid, p_start_date date, p_base_amount numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_discount public.tenant_package_discounts%rowtype;
  v_base numeric(12,2);
  v_saved numeric(12,2);
begin
  v_base:=round(coalesce(p_base_amount,0),2);
  if v_base <= 0 or p_start_date is null then
    return jsonb_build_object('discount_id',null,'base_amount',v_base,'discount_amount',0,'amount_due',v_base,'percent',0);
  end if;
  select * into v_discount from public.tenant_package_discounts
  where tenant_id=p_tenant_id and package_id=p_package_id and status='active'
    and p_start_date between valid_from and valid_until
  order by valid_from desc,id desc limit 1;
  if not found then
    return jsonb_build_object('discount_id',null,'base_amount',v_base,'discount_amount',0,'amount_due',v_base,'percent',0);
  end if;
  v_saved:=round(v_base*v_discount.percent/100,2);
  return jsonb_build_object(
    'discount_id',v_discount.id,'title',v_discount.title,'percent',v_discount.percent,
    'valid_from',v_discount.valid_from,'valid_until',v_discount.valid_until,
    'base_amount',v_base,'discount_amount',v_saved,'amount_due',v_base-v_saved
  );
end $function$;
revoke all on function app.tenant_discount_quote(uuid,uuid,date,numeric) from public,anon,authenticated,service_role;
-- Production source md5 fe53b71b9741e9ca13f5b6594fd973e8
CREATE OR REPLACE FUNCTION app.billing_period_end_date(p_start date, p_interval text)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  select case when p_interval='yearly'
    then (p_start + interval '1 year')::date
    else (p_start + interval '1 month')::date
  end;
$function$;
revoke all on function app.billing_period_end_date(date,text) from public,anon,authenticated,service_role;
-- Production source md5 2755691adaabdcc39728769cfc14f11f
CREATE OR REPLACE FUNCTION app.reconcile_subscription_billing_period_to_contract(p_contract_id uuid, p_actor_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_contract public.tenant_subscription_contracts%rowtype;
  v_settlement public.tenant_subscription_settlements%rowtype;
  v_cycle public.tenant_billing_cycles%rowtype;
  v_receipt public.tenant_subscription_receipts%rowtype;
  v_open_cycle public.tenant_billing_cycles%rowtype;
  v_start date;
  v_end date;
  v_next_start date;
  v_next_end date;
  v_actor uuid;
  v_reason text:=nullif(left(trim(coalesce(p_reason,'')),600),'');
begin
  select * into v_contract
  from public.tenant_subscription_contracts
  where id=p_contract_id
  for update;
  if not found then raise exception 'contract_not_found'; end if;
  if v_contract.started_at is null
     or v_contract.ended_at is null
     or v_contract.ended_at<=v_contract.started_at then
    return jsonb_build_object('reconciled',false,'reason','contract_window_invalid');
  end if;

  v_start:=(v_contract.started_at at time zone 'Asia/Bangkok')::date;
  v_end:=(v_contract.ended_at at time zone 'Asia/Bangkok')::date;
  v_next_start:=v_end;
  v_next_end:=app.billing_period_end_date(
    v_next_start,
    case when v_contract.billing_interval='yearly' then 'yearly' else 'monthly' end
  );

  select s.* into v_settlement
  from public.tenant_subscription_settlements s
  where s.tenant_id=v_contract.tenant_id
    and s.package_id=v_contract.package_id
  order by s.created_at desc,s.id desc
  limit 1;

  if v_settlement.id is not null then
    select * into v_cycle
    from public.tenant_billing_cycles
    where id=v_settlement.billing_cycle_id
    for update;

    if v_cycle.id is not null
       and (v_cycle.period_start<>v_start or v_cycle.period_end<>v_end) then
      update public.tenant_billing_cycles
      set period_start=v_start,
          period_end=v_end,
          updated_at=now(),
          metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object(
            'period_source','tenant_contract_admin_correction',
            'contract_id',v_contract.id,
            'corrected_at',now()
          )
      where id=v_cycle.id;

      select * into v_receipt
      from public.tenant_subscription_receipts
      where billing_cycle_id=v_cycle.id
      order by issued_at desc
      limit 1;

      if v_receipt.id is not null then
        insert into public.tenant_subscription_receipt_annotations(
          receipt_id,tenant_id,correction_note,updated_at,updated_by,metadata
        ) values (
          v_receipt.id,v_contract.tenant_id,
          coalesce(v_reason,'แก้ไขช่วงบริการให้ตรงตามสัญญา Tenants / Stores')
            ||' · ช่วงบริการที่ถูกต้อง '||v_start::text||' ถึง '||v_end::text
            ||' · ยอดรับเงินจริง เลขอ้างอิงธนาคาร เลขที่ใบเสร็จ และ Settlement เดิมไม่เปลี่ยนแปลง',
          now(),p_actor_id,
          jsonb_build_object(
            'source','tenant_contract_period_reconciliation',
            'contract_id',v_contract.id,
            'original_period_start',v_receipt.package_snapshot->>'period_start',
            'original_period_end',v_receipt.package_snapshot->>'period_end',
            'corrected_period_start',v_start,
            'corrected_period_end',v_end,
            'settlement_immutable',true,
            'receipt_snapshot_immutable',true
          )
        )
        on conflict(receipt_id) do update set
          correction_note=excluded.correction_note,
          updated_at=excluded.updated_at,
          updated_by=excluded.updated_by,
          metadata=coalesce(public.tenant_subscription_receipt_annotations.metadata,'{}'::jsonb)
            ||excluded.metadata;
      end if;
    end if;
  end if;

  select bc.* into v_open_cycle
  from public.tenant_billing_cycles bc
  where bc.tenant_id=v_contract.tenant_id
    and bc.package_id=v_contract.package_id
    and bc.status not in ('paid','cancelled')
    and coalesce(bc.amount_paid,0)<coalesce(bc.amount_due,0)
    and not exists(
      select 1 from public.tenant_subscription_settlements s
      where s.billing_cycle_id=bc.id
    )
  order by bc.created_at desc
  limit 1
  for update;

  if v_open_cycle.id is not null then
    update public.tenant_billing_cycles
    set period_start=v_next_start,
        period_end=v_next_end,
        amount_due=coalesce(nullif(v_contract.amount_per_cycle,0),amount_due),
        updated_at=now(),
        metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object(
          'source','tenant_contract_admin_correction',
          'contract_id',v_contract.id,
          'last_synced_at',now()
        )
    where id=v_open_cycle.id;
  end if;

  update public.tenant_data_lifecycle
  set first_package_started_at=coalesce(first_package_started_at,v_contract.started_at),
      current_package_started_at=v_contract.started_at,
      subscription_expires_at=case
        when lifecycle_status='trial' then subscription_expires_at
        else v_contract.ended_at
      end,
      updated_at=now()
  where tenant_id=v_contract.tenant_id;

  select id into v_actor from public.users_profiles where id=p_actor_id;
  if v_actor is not null then
    insert into public.audit_logs(
      tenant_id,actor_user_id,actor_role,action,target_table,target_id,metadata,
      user_id,role,module,entity_type,entity_id,before_data,after_data
    ) values (
      v_contract.tenant_id,v_actor,'it_admin',
      'subscription_billing_period_contract_reconciled',
      'tenant_subscription_contracts',v_contract.id,
      jsonb_build_object(
        'reason',v_reason,'contract_id',v_contract.id,
        'financial_records_immutable',true
      ),
      v_actor,'it_admin','it_admin',
      'tenant_subscription_contracts',v_contract.id::text,
      '{}'::jsonb,
      jsonb_build_object(
        'current_period_start',v_start,
        'current_period_end',v_end,
        'next_period_start',v_next_start,
        'next_period_end',v_next_end
      )
    );
  end if;

  return jsonb_build_object(
    'reconciled',true,
    'tenant_id',v_contract.tenant_id,
    'contract_id',v_contract.id,
    'current_period_start',v_start,
    'current_period_end',v_end,
    'next_period_start',v_next_start,
    'next_period_end',v_next_end,
    'financial_records_immutable',true
  );
end;
$function$;
revoke all on function app.reconcile_subscription_billing_period_to_contract(uuid,uuid,text) from public,anon,authenticated,service_role;
-- Production source md5 2e55637124b366634f5b6dc5e47f7f33
CREATE OR REPLACE FUNCTION app.revoke_provisional_subscription_access(p_request_id uuid, p_reason text, p_actor_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_req public.tenant_subscription_payment_requests%rowtype;
  v_reason text:=coalesce(nullif(trim(p_reason),''),'subscription_payment_rejected');
begin
  select * into v_req
  from public.tenant_subscription_payment_requests
  where id=p_request_id
  for update;
  if not found then raise exception 'payment_request_not_found'; end if;
  if v_req.provisional_access_granted_at is null then
    return jsonb_build_object('revoked',false,'reason','provisional_not_granted');
  end if;
  if exists(
    select 1 from public.tenant_subscription_settlements s
    where s.payment_request_id=p_request_id
  ) then
    return jsonb_build_object('revoked',false,'reason','already_settled');
  end if;

  update public.tenant_subscription_payment_requests
  set provisional_access_revoked_at=coalesce(provisional_access_revoked_at,now()),
      auto_check_reason=v_reason,
      updated_at=now()
  where id=p_request_id;

  update public.tenant_data_lifecycle
  set lifecycle_status='expired',
      access_locked=true,
      grace_until=null,
      lock_reason=case
        when v_reason='it_review_timeout' then 'subscription_payment_review_timeout'
        else 'subscription_payment_rejected'
      end,
      payment_review_status=case
        when v_reason='it_review_timeout' then 'under_review'
        else 'rejected'
      end,
      payment_reviewed_at=case
        when v_reason='it_review_timeout' then payment_reviewed_at
        else now()
      end,
      payment_reviewed_by=case
        when v_reason='it_review_timeout' then payment_reviewed_by
        else p_actor_id
      end,
      updated_at=now(),
      metadata=(coalesce(metadata,'{}'::jsonb)-'provisional_access_expires_at')
        ||jsonb_build_object(
          'last_provisional_revoke_reason',v_reason,
          'last_provisional_revoked_at',now(),
          'support_required',true
        )
  where tenant_id=v_req.tenant_id;

  return jsonb_build_object(
    'revoked',true,'tenant_id',v_req.tenant_id,'reason',v_reason
  );
end;
$function$;
revoke all on function app.revoke_provisional_subscription_access(uuid,text,uuid) from public,anon,authenticated,service_role;
-- Production source md5 56d0bfea8d9a84bbfda0deaf4549b2c6
CREATE OR REPLACE FUNCTION app.apply_custom_contract_limits()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_quota_mode text;
  v_request_id uuid;
  v_snapshot jsonb;
  v_terms public.tenant_custom_package_terms%rowtype;
  v_approval jsonb;
  v_stored_previous jsonb;
  v_still_same boolean:=false;
  v_explicit_limits jsonb;
begin
  select quota_mode into v_quota_mode
  from public.subscription_packages
  where id = new.package_id;

  if coalesce(v_quota_mode,'standard') <> 'custom' then
    return new;
  end if;

  begin
    v_request_id := nullif(
      coalesce(new.metadata->>'payment_request_id', new.metadata->>'last_payment_request_id'),
      ''
    )::uuid;
  exception when others then
    v_request_id := null;
  end;

  if v_request_id is not null then
    select metadata->'custom_terms_snapshot' into v_snapshot
    from public.tenant_subscription_payment_requests
    where id = v_request_id
      and tenant_id = new.tenant_id;
  end if;

  if v_snapshot is not null and jsonb_typeof(v_snapshot) = 'object' then
    if coalesce(v_snapshot->>'max_branches','') !~ '^[1-9][0-9]*$'
       or coalesce(v_snapshot->>'max_devices','') !~ '^[1-9][0-9]*$'
       or coalesce(v_snapshot->>'max_users','') !~ '^[1-9][0-9]*$' then
      raise exception 'custom_terms_snapshot_invalid';
    end if;

    new.max_branches := (v_snapshot->>'max_branches')::integer;
    new.branch_limit := new.max_branches;
    new.max_devices := (v_snapshot->>'max_devices')::integer;
    new.terminal_limit_per_branch := new.max_devices;
    new.max_users := (v_snapshot->>'max_users')::integer;
    new.metadata := coalesce(new.metadata,'{}'::jsonb)
      || jsonb_build_object('custom_terms_snapshot',v_snapshot);
    return new;
  end if;

  -- Explicitly authorized provisioning limits remain separate from draft pricing.
  v_explicit_limits := coalesce(new.metadata,'{}'::jsonb)->'it_approved_custom_limits';
  if v_explicit_limits is not null and jsonb_typeof(v_explicit_limits)='object' then
    if coalesce(v_explicit_limits->>'max_branches','') !~ '^[1-9][0-9]*$'
       or coalesce(v_explicit_limits->>'max_devices','') !~ '^[1-9][0-9]*$'
       or coalesce(v_explicit_limits->>'max_users','') !~ '^[1-9][0-9]*$'
       or coalesce(v_explicit_limits->>'approved_at','')=''
       or coalesce(v_explicit_limits->>'approved_by','')=''
       or (v_explicit_limits->>'max_branches')::numeric > 2000000000
       or (v_explicit_limits->>'max_devices')::numeric > 2000000000
       or (v_explicit_limits->>'max_users')::numeric > 2000000000 then
      raise exception 'it_custom_capacity_authorization_invalid';
    end if;
    new.max_branches := (v_explicit_limits->>'max_branches')::integer;
    new.branch_limit := new.max_branches;
    new.max_devices := (v_explicit_limits->>'max_devices')::integer;
    new.terminal_limit_per_branch := new.max_devices;
    new.max_users := (v_explicit_limits->>'max_users')::integer;
    return new;
  end if;

  -- IT-saved operational capacity is distinct from pricing/payment approval.
  v_approval:=new.metadata->'it_approved_custom_limits';
  if jsonb_typeof(v_approval)='object' then
    if coalesce(v_approval->>'max_branches','') !~ '^[1-9][0-9]*$'
       or coalesce(v_approval->>'max_devices','') !~ '^[1-9][0-9]*$'
       or coalesce(v_approval->>'max_users','') !~ '^[1-9][0-9]*$'
       or coalesce(v_approval->>'terms_version','') !~ '^[1-9][0-9]*$'
       or nullif(v_approval->>'approved_at','') is null
       or nullif(v_approval->>'approved_by','') is null then
      raise exception 'custom_provisioning_approval_invalid';
    end if;
    if (v_approval->>'max_branches')::numeric>2147483647
       or (v_approval->>'max_devices')::numeric>2147483647
       or (v_approval->>'max_users')::numeric>2147483647 then
       raise exception 'custom_provisioning_approval_overflow';
    end if;
    if tg_op='UPDATE' then
      v_stored_previous:=old.metadata->'it_approved_custom_limits';
      v_still_same:=v_stored_previous=v_approval
        and v_stored_previous is not null
        and old.package_id=new.package_id;
    end if;
    if not v_still_same then
      select * into v_terms from public.tenant_custom_package_terms
      where tenant_id=new.tenant_id and package_id=new.package_id;
      if not found
         or (v_approval->>'terms_version')::bigint<>v_terms.version
         or (v_approval->>'max_branches')::integer<>v_terms.max_branches
         or (v_approval->>'max_devices')::integer<>v_terms.max_devices
         or (v_approval->>'max_users')::integer<>v_terms.max_users then
        raise exception 'custom_provisioning_approval_does_not_match_it_terms';
      end if;
    end if;
    new.max_branches:=(v_approval->>'max_branches')::integer;
    new.branch_limit:=new.max_branches;
    new.max_devices:=(v_approval->>'max_devices')::integer;
    new.terminal_limit_per_branch:=new.max_devices;
    new.max_users:=(v_approval->>'max_users')::integer;
    return new;
  end if;

  -- Trial registrations do not yet have a payment request. They may use an
  -- IT-reviewed tenant terms row; otherwise remain at the minimum safe quota.
  select * into v_terms
  from public.tenant_custom_package_terms
  where tenant_id = new.tenant_id
    and package_id = new.package_id
    and status in ('approved','active');

  if found then
    new.max_branches := v_terms.max_branches;
    new.branch_limit := v_terms.max_branches;
    new.max_devices := v_terms.max_devices;
    new.terminal_limit_per_branch := v_terms.max_devices;
    new.max_users := v_terms.max_users;
  else
    new.max_branches := 1;
    new.branch_limit := 1;
    new.max_devices := 1;
    new.terminal_limit_per_branch := 1;
    new.max_users := 1;
  end if;

  return new;
end;
$function$;
revoke all on function app.apply_custom_contract_limits() from public,anon,authenticated,service_role;
-- Production source md5 14c65deaf7703976eb0e2515279d6631
CREATE OR REPLACE FUNCTION app.preserve_contract_base_price_for_promotion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_settlement public.tenant_subscription_settlements%rowtype;
  v_base numeric(12,2);
  v_quote jsonb;
  v_settlement_id uuid;
begin
  if tg_op='UPDATE' then
    if old.package_id<>new.package_id or old.billing_interval<>new.billing_interval
       or coalesce(old.amount_per_cycle,0)<=0
       or new.amount_per_cycle=old.amount_per_cycle then return new; end if;
    v_base:=old.amount_per_cycle;
    if coalesce(new.metadata->>'last_settlement_id','') !~ '^[0-9a-f-]{36}$' then return new; end if;
    v_settlement_id:=(new.metadata->>'last_settlement_id')::uuid;
  else
    if coalesce(new.metadata->>'settlement_id','') !~ '^[0-9a-f-]{36}$' then return new; end if;
    v_settlement_id:=(new.metadata->>'settlement_id')::uuid;
    select c.amount_per_cycle into v_base
    from public.tenant_subscription_contracts c
    where c.tenant_id=new.tenant_id and c.package_id=new.package_id
      and c.billing_interval=new.billing_interval and c.amount_per_cycle>0
    order by c.created_at desc,c.id desc limit 1;
    if coalesce(v_base,0)<=0 then return new; end if;
  end if;

  select * into v_settlement from public.tenant_subscription_settlements
    where id=v_settlement_id and tenant_id=new.tenant_id and package_id=new.package_id;
  if not found then return new; end if;
  v_quote:=app.tenant_discount_quote(new.tenant_id,new.package_id,v_settlement.period_start,v_base);
  if (v_quote->>'discount_id') is not null
     and new.amount_per_cycle=(v_quote->>'amount_due')::numeric
     and v_settlement.amount_received=new.amount_per_cycle then
    new.amount_per_cycle:=v_base;
    new.metadata:=coalesce(new.metadata,'{}'::jsonb)||jsonb_build_object(
      'last_tenant_discount_settlement',jsonb_build_object(
        'discount_id',v_quote->>'discount_id','settlement_id',v_settlement.id,
        'base_amount',v_base,'discounted_payment',v_settlement.amount_received
      )
    );
  end if;
  return new;
end $function$;
revoke all on function app.preserve_contract_base_price_for_promotion() from public,anon,authenticated,service_role;
-- Production source md5 1ef07d724e8e8f6c87793f1f916f70b0
CREATE OR REPLACE FUNCTION app.tenant_discount_before_billing_cycle()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_base numeric(12,2);
  v_quote jsonb;
begin
  if new.status in ('paid','cancelled') or coalesce(new.amount_paid,0)>0 then return new; end if;
  if tg_op='UPDATE' then
    if old.status in ('paid','cancelled') or coalesce(old.amount_paid,0)>0
       or exists(select 1 from public.tenant_subscription_settlements where billing_cycle_id=old.id)
    then return new; end if;
  end if;
  if coalesce(new.metadata->>'source','') not in ('automatic_contract_cycle','tenant_contract_admin_correction') then
    return new;
  end if;
  select amount_per_cycle into v_base from public.tenant_subscription_contracts
  where tenant_id=new.tenant_id and package_id=new.package_id
    and status not in ('cancelled','suspended')
  order by created_at desc,id desc limit 1;
  if coalesce(v_base,0)<=0 then return new; end if;
  v_quote:=app.tenant_discount_quote(new.tenant_id,new.package_id,new.period_start,v_base);
  if (v_quote->>'discount_id') is not null then
    new.amount_due:=(v_quote->>'amount_due')::numeric;
    new.metadata:=coalesce(new.metadata,'{}'::jsonb)||jsonb_build_object('tenant_discount',v_quote);
  elsif coalesce(new.metadata,'{}'::jsonb) ? 'tenant_discount' then
    -- The worker regenerated this still-unpaid cycle outside the promotion window.
    new.amount_due:=v_base;
    new.metadata:=new.metadata - 'tenant_discount';
  end if;
  return new;
end $function$;
revoke all on function app.tenant_discount_before_billing_cycle() from public,anon,authenticated,service_role;
-- Production source md5 186d8f917c3831e371244b00fef89187
CREATE OR REPLACE FUNCTION app.sync_admin_contract_billing_period()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_correction jsonb;
  v_old_correction jsonb;
  v_actor uuid;
  v_reason text;
begin
  v_correction:=coalesce(new.metadata->'last_admin_contract_correction','{}'::jsonb);
  v_old_correction:=coalesce(old.metadata->'last_admin_contract_correction','{}'::jsonb);

  if (new.started_at,new.ended_at) is not distinct from (old.started_at,old.ended_at)
     or v_correction=v_old_correction then
    return new;
  end if;

  if coalesce(v_correction->>'corrected_by','') ~ '^[0-9a-fA-F-]{36}$' then
    v_actor:=(v_correction->>'corrected_by')::uuid;
  end if;
  v_reason:=nullif(v_correction->>'reason','');

  perform app.reconcile_subscription_billing_period_to_contract(new.id,v_actor,v_reason);
  return new;
end;
$function$;
revoke all on function app.sync_admin_contract_billing_period() from public,anon,authenticated,service_role;
-- Production source md5 5b558c87ffb60f37688bec006830f157
CREATE OR REPLACE FUNCTION app.subscription_payment_rejection_lock()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
begin
  if new.status='rejected'
     and old.status is distinct from new.status
     and new.provisional_access_granted_at is not null
     and new.provisional_access_revoked_at is null then
    perform app.revoke_provisional_subscription_access(
      new.id,'it_rejected',new.reviewed_by
    );
  end if;
  return new;
end;
$function$;
revoke all on function app.subscription_payment_rejection_lock() from public,anon,authenticated,service_role;

create trigger trg_apply_custom_contract_limits before insert or update of package_id,max_branches,max_devices,max_users,metadata on public.tenant_subscription_contracts for each row execute function app.apply_custom_contract_limits();
create trigger preserve_promo_contract_base_price before insert or update of amount_per_cycle on public.tenant_subscription_contracts for each row execute function app.preserve_contract_base_price_for_promotion();
create trigger tenant_discount_billing_cycle_guard before insert or update of amount_due,period_start,period_end,package_id,tenant_id on public.tenant_billing_cycles for each row execute function app.tenant_discount_before_billing_cycle();
create trigger trg_sync_admin_contract_billing_period after update of started_at,ended_at,metadata on public.tenant_subscription_contracts for each row execute function app.sync_admin_contract_billing_period();
create trigger trg_subscription_payment_rejection_lock after update of status on public.tenant_subscription_payment_requests for each row execute function app.subscription_payment_rejection_lock();

do $test$
declare
 t uuid:='00000000-0000-0000-0000-000000000001'; pkg uuid:='00000000-0000-0000-0000-000000000021';
 a uuid:='00000000-0000-0000-0000-000000000031'; c uuid:='00000000-0000-0000-0000-000000000b05';
 req uuid:='00000000-0000-0000-0000-000000000b15'; rejected uuid:='00000000-0000-0000-0000-000000000b16';
 discount uuid:='00000000-0000-0000-0000-000000000b31'; start_day date; end_day date; v_contract uuid; v_result jsonb; sid uuid; rid uuid; receipt_before jsonb; settlement_before jsonb;
begin
 select period_end into strict start_day from public.tenant_billing_cycles where id='00000000-0000-0000-0000-000000000b04';
 end_day:=start_day+30;
 insert into public.tenant_custom_package_terms(tenant_id,package_id,status,approved_at,version,max_branches,max_devices,max_users,yearly_price,monthly_price,retention_months)
 values(t,pkg,'approved',now(),1,3,4,9,960,80,12);
 insert into public.tenant_package_discounts values(discount,t,pkg,'active',start_day,start_day,20,'Synthetic 20%');
 insert into public.tenant_billing_cycles(id,tenant_id,package_id,period_start,period_end,amount_due,amount_paid,status,metadata)
 values(c,t,pkg,start_day,end_day,100,0,'open','{"source":"automatic_contract_cycle"}');
 if not exists(select 1 from public.tenant_billing_cycles where id=c and amount_due=80 and metadata->'tenant_discount'->>'discount_id'=discount::text) then raise exception 'RW_PROMOTION_BILLING_GUARD';end if;
 insert into public.tenant_subscription_payment_requests(id,tenant_id,requested_package_id,status,metadata,request_type,currency,amount_reported)
 values(req,t,pkg,'under_review',jsonb_build_object('kind','payment_notice','source','it_custom_agreement','billing_interval','monthly','expected_amount','80.00','billing_cycle_id',c,'custom_terms_snapshot',jsonb_build_object('terms_version',1,'proposed_billing_interval','monthly','max_branches',3,'max_devices',4,'max_users',9,'retention_months',12)),'renewal','THB',80);
 begin
  perform public.settle_subscription_payment(req,a,'SYNTHETIC-RW-CUSTOM-WRONG',clock_timestamp(),100,'Fixture');
  raise exception 'EXPECTED_FAILURE';
 exception when others then if sqlerrm<>'verified_amount_mismatch' then raise;end if;end;

 -- First reproduce the captured production body's UTC date-cast discrepancy.
 -- Roll back the entire original settlement, never weaken the price assertion.
 perform set_config('TimeZone','UTC',true);
 begin
  v_result:=public.settle_subscription_payment(req,a,'SYNTHETIC-RW-CUSTOM-UTC-BASELINE',clock_timestamp(),80,'Fixture');
  sid:=(v_result->>'settlement_id')::uuid;
  if not exists(select 1 from public.tenant_subscription_settlements where id=sid and period_start=start_day-1 and period_end=end_day-1)
     or not exists(select 1 from public.tenant_subscription_contracts where tenant_id=t and status='active' and amount_per_cycle=80) then
   raise exception 'RW_UTC_BASELINE_REPRODUCTION_FAILED';
  end if;
  raise exception 'RW_EXPECTED_UTC_BASELINE_ROLLBACK';
 exception when others then if sqlerrm<>'RW_EXPECTED_UTC_BASELINE_ROLLBACK' then raise;end if;end;
 if exists(select 1 from public.tenant_subscription_settlements where payment_request_id=req) or not exists(select 1 from public.tenant_billing_cycles where id=c and status='open' and amount_paid=0) then raise exception 'RW_UTC_BASELINE_ROLLBACK_FAILED';end if;
 raise notice 'RW CAPTURED SETTLEMENT UTC PERIOD / PROMOTION REGRESSION REPRODUCED';

 -- Candidate-only correction of all business-date projections. The captured
 -- source file remains unchanged; no tracked migration or production change.
 declare
  body text:=pg_get_functiondef('public.settle_subscription_payment(uuid,uuid,text,timestamptz,numeric,text)'::regprocedure);
 begin
  if (length(body)-length(replace(body,'v_base::date','')))/length('v_base::date')<>4
     or (length(body)-length(replace(body,'v_new_expiry::date','')))/length('v_new_expiry::date')<>4 then
   raise exception 'RW_SETTLEMENT_DATE_PATCH_SOURCE_DRIFT';
  end if;
  execute replace(replace(body,'v_base::date','(v_base at time zone ''Asia/Bangkok'')::date'),'v_new_expiry::date','(v_new_expiry at time zone ''Asia/Bangkok'')::date');
 end;
 v_result:=public.settle_subscription_payment(req,a,'SYNTHETIC-RW-CUSTOM-PROMO',clock_timestamp(),80,'Fixture');
 if not(v_result @> '{"already_settled":false}') then raise exception 'RW_CUSTOM_SETTLEMENT';end if;
 sid:=(v_result->>'settlement_id')::uuid;rid:=(v_result->>'receipt_id')::uuid;
 select id into strict v_contract from public.tenant_subscription_contracts where tenant_id=t and status='active';
 if not exists(select 1 from public.tenant_subscription_contracts where id=v_contract and max_branches=3 and branch_limit=3 and max_devices=4 and terminal_limit_per_branch=4 and max_users=9 and amount_per_cycle=100 and metadata->'sales_modes'->>'retail_wholesale'='true' and metadata->'last_tenant_discount_settlement'->>'discount_id'=discount::text) then raise exception 'RW_CUSTOM_LIMITS_OR_PROMOTION_BASE';end if;
 if not exists(select 1 from public.tenant_billing_cycles where id=c and status='paid' and amount_paid=80 and amount_due=80) then raise exception 'RW_DISCOUNTED_CYCLE';end if;
 if not exists(select 1 from public.tenant_subscription_settlements where id=sid and period_start=start_day and period_end=end_day and amount_received=80)
    or not exists(select 1 from public.tenant_subscription_receipts where id=rid and package_snapshot->>'period_start'=start_day::text and package_snapshot->>'period_end'=end_day::text)
    or v_result->>'period_start' is distinct from start_day::text or v_result->>'period_end' is distinct from end_day::text then raise exception 'RW_SETTLEMENT_BUSINESS_DATE_INTEGRITY';end if;
 if not(public.settle_subscription_payment(req,a,'SYNTHETIC-RW-CUSTOM-PROMO',clock_timestamp(),80,'Fixture') @> jsonb_build_object('already_settled',true,'settlement_id',sid,'receipt_id',rid))
    or (select count(*) from public.tenant_subscription_settlements where payment_request_id=req)<>1 or (select count(*) from public.tenant_subscription_receipts where payment_request_id=req)<>1 then raise exception 'RW_CUSTOM_PROMO_REPLAY';end if;

 select to_jsonb(s) into strict settlement_before from public.tenant_subscription_settlements s where id=sid;
 select to_jsonb(r) into strict receipt_before from public.tenant_subscription_receipts r where id=rid and amount=80;
 -- Admin period correction must annotate, not rewrite the financial snapshots.
 update public.tenant_subscription_contracts set started_at=started_at+interval '1 day',ended_at=ended_at+interval '1 day',metadata=metadata||'{"last_admin_contract_correction":{"reason":"Synthetic period correction"}}'::jsonb where id=v_contract;
 if not exists(select 1 from public.tenant_billing_cycles where id=c and period_start=start_day+1 and period_end=end_day+1) or not exists(select 1 from public.tenant_subscription_receipt_annotations where receipt_id=rid and metadata @> '{"receipt_snapshot_immutable":true,"settlement_immutable":true}') then raise exception 'RW_ADMIN_BILLING_CORRECTION';end if;
 if settlement_before is distinct from (select to_jsonb(s) from public.tenant_subscription_settlements s where id=sid) or receipt_before is distinct from (select to_jsonb(r) from public.tenant_subscription_receipts r where id=rid) then raise exception 'RW_BILLING_SNAPSHOT_MUTATED';end if;
 -- Rejection of an unsettled provisional request must lock POS runtime.
 insert into public.tenant_subscription_payment_requests(id,tenant_id,requested_package_id,status,metadata,request_type,currency,amount_reported,provisional_access_granted_at)
 values(rejected,t,pkg,'under_review','{"kind":"payment_notice"}','renewal','THB',100,clock_timestamp());
 update public.tenant_subscription_payment_requests set status='rejected',reviewed_by=a where id=rejected;
 if not exists(select 1 from public.tenant_subscription_payment_requests where id=rejected and provisional_access_revoked_at is not null) or not exists(select 1 from public.tenant_subscription_runtime where tenant_id=t and access_locked and lifecycle_status='expired' and lock_reason='subscription_payment_rejected') then raise exception 'RW_PROVISIONAL_REJECTION_LOCK';end if;
 if exists(select 1 from public.tenant_subscription_settlements where payment_request_id=rejected) then raise exception 'RW_REJECTED_PAYMENT_SETTLED';end if;
end $test$;
rollback;
select 'RW REMAINING SETTLEMENT TRIGGERS / CUSTOM PROMOTION ADMIN CORRECTION REJECTION PASSED (SYNTHETIC)';
SQL

# Exercise the exact review-only migration file independently of the in-DO
# regression. Model the production service-role ACL only inside rollback.
"${PSQL[@]}" <<'SQL'
begin;
do $guard$ begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or
 (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1'
 then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
 if has_function_privilege('service_role','public.settle_subscription_payment(uuid,uuid,text,timestamptz,numeric,text)','execute') then raise exception 'RW_CLONE_UNEXPECTED_SETTLEMENT_GRANT';end if;
end $guard$;
grant execute on function public.settle_subscription_payment(uuid,uuid,text,timestamptz,numeric,text) to service_role;
\i docs/sql/release/subscription-settlement-bangkok-date-candidate.sql
rollback;
do $test$ begin
 if md5(pg_get_functiondef('public.settle_subscription_payment(uuid,uuid,text,timestamptz,numeric,text)'::regprocedure))<>'f21d2c42c9f9965838d138763ea98008'
 or has_function_privilege('service_role','public.settle_subscription_payment(uuid,uuid,text,timestamptz,numeric,text)','execute')
 then raise exception 'RW_SETTLEMENT_MIGRATION_ROLLBACK_FAILED';end if;
end $test$;
select 'RW SETTLEMENT MIGRATION FILE / EXACT FINGERPRINT / ACL / ROLLBACK PASSED';
SQL

# Canonical due-state path: captured production functions, synthetic schema only.
# Apply the same reviewed migration file inside rollback. No production writes.
"${PSQL[@]}" <<'SQL'
begin;
do $guard$ begin
 if current_database()<>'rw_cash_auth_test' or inet_server_addr() is null or
 (select shobj_description(oid,'pg_database') from pg_database where datname=current_database()) is distinct from 'rw-cash-auth-disposable-v1'
 then raise exception 'RW_DISPOSABLE_FIXTURE_REQUIRED';end if;
end $guard$;
grant execute on function public.settle_subscription_payment(uuid,uuid,text,timestamptz,numeric,text) to service_role;
\i docs/sql/release/subscription-settlement-bangkok-date-candidate.sql
revoke execute on function public.settle_subscription_payment(uuid,uuid,text,timestamptz,numeric,text) from service_role;
alter table public.tenant_subscription_payment_requests add column if not exists created_at timestamptz default clock_timestamp(),add column if not exists auto_check_status text,add column if not exists provisional_access_granted_at timestamptz,add column if not exists provisional_access_revoked_at timestamptz,add column if not exists provisional_access_expires_at timestamptz;
alter table public.tenant_billing_cycles add column if not exists created_at timestamptz default clock_timestamp();
drop function public.subscription_billing_due_state(uuid);
-- Production definition md5 fe53b71b9741e9ca13f5b6594fd973e8
CREATE OR REPLACE FUNCTION app.billing_period_end_date(p_start date, p_interval text)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  select case when p_interval='yearly'
    then (p_start + interval '1 year')::date
    else (p_start + interval '1 month')::date
  end;
$function$;
revoke all on function app.billing_period_end_date(date,text) from public,anon,authenticated,service_role;
-- Production definition md5 ef42e24646d873c129b71a5cc8fc223a
CREATE OR REPLACE FUNCTION app.subscription_billing_due_state(p_tenant_id uuid, p_as_of timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
declare
  v_tenant public.tenants%rowtype;
  v_lifecycle public.tenant_data_lifecycle%rowtype;
  v_contract public.tenant_subscription_contracts%rowtype;
  v_package public.subscription_packages%rowtype;
  v_cycle public.tenant_billing_cycles%rowtype;
  v_request public.tenant_subscription_payment_requests%rowtype;
  v_expiry timestamptz;
  v_interval text;
  v_amount numeric(12,2);
  v_days integer;
  v_status text;
  v_kind text;
  v_self_service boolean:=false;
  v_support boolean:=false;
  v_prepaid boolean:=false;
  v_period_start date;
  v_period_end date;
  v_amount_paid numeric(12,2):=0;
  v_now timestamptz:=coalesce(p_as_of,now());
  v_provisional_active boolean:=false;
begin
  select * into v_tenant from public.tenants where id=p_tenant_id;
  if not found then
    return jsonb_build_object(
      'status','not_found','payable_now',false,
      'self_service_payment_allowed',false,'tenant_id',p_tenant_id
    );
  end if;

  select * into v_lifecycle from public.tenant_data_lifecycle where tenant_id=p_tenant_id;
  select * into v_contract
  from public.tenant_subscription_contracts
  where tenant_id=p_tenant_id
  order by created_at desc,id desc
  limit 1;

  if v_contract.package_id is not null then
    select * into v_package from public.subscription_packages where id=v_contract.package_id;
  elsif v_tenant.package_id is not null then
    select * into v_package from public.subscription_packages where id=v_tenant.package_id;
  end if;

  v_interval:=case when v_contract.billing_interval='yearly' then 'yearly' else 'monthly' end;
  v_amount:=coalesce(
    nullif(v_contract.amount_per_cycle,0),
    case when v_interval='yearly' then v_package.yearly_price else v_package.monthly_price end
  );

  if not coalesce(v_tenant.is_active,false)
     or v_lifecycle.lifecycle_status in ('sales_demo','suspended','archived')
     or v_contract.status in ('suspended','cancelled')
     or coalesce(v_lifecycle.metadata->>'quota_exempt','false')='true' then
    return jsonb_build_object(
      'tenant_id',p_tenant_id,'kind','internal_demo','status','not_payable',
      'payable_now',false,'self_service_payment_allowed',false,'support_required',false,
      'amount_due',0,'amount_paid',0,'outstanding',0,
      'currency',coalesce(v_contract.currency,'THB'),
      'billing_interval',v_interval,
      'package_id',v_package.id,'package_code',v_package.code,'package_name',v_package.name,
      'access_locked',coalesce(v_lifecycle.access_locked,false),
      'lock_reason',v_lifecycle.lock_reason,'source','derived_entitlement'
    );
  end if;

  if v_contract.status='trial'
     or (v_lifecycle.lifecycle_status='trial' and v_lifecycle.first_package_started_at is null) then
    v_kind:='trial';
    v_expiry:=coalesce(v_lifecycle.trial_expires_at,v_contract.ended_at);
    v_prepaid:=coalesce(v_lifecycle.metadata->>'prepaid_activation_state','')='pending_trial_completion';
  else
    v_kind:='subscription';
    v_expiry:=coalesce(v_lifecycle.subscription_expires_at,v_contract.ended_at);
  end if;

  if v_expiry is null or v_package.id is null or coalesce(v_amount,0)<=0 then
    return jsonb_build_object(
      'tenant_id',p_tenant_id,'kind',coalesce(v_kind,'none'),'status','not_payable',
      'payable_now',false,'self_service_payment_allowed',false,'support_required',false,
      'amount_due',coalesce(v_amount,0),'amount_paid',0,'outstanding',coalesce(v_amount,0),
      'currency',coalesce(v_contract.currency,'THB'),'billing_interval',v_interval,
      'package_id',v_package.id,'package_code',v_package.code,'package_name',v_package.name,
      'current_service_end',v_expiry,
      'access_locked',coalesce(v_lifecycle.access_locked,false),
      'lock_reason',v_lifecycle.lock_reason,'source','derived_entitlement'
    );
  end if;

  v_period_start:=(v_expiry at time zone 'Asia/Bangkok')::date;
  v_period_end:=app.billing_period_end_date(v_period_start,v_interval);

  select bc.* into v_cycle
  from public.tenant_billing_cycles bc
  where bc.tenant_id=p_tenant_id
    and bc.package_id=v_package.id
    and bc.status not in ('paid','cancelled')
    and coalesce(bc.amount_paid,0)<coalesce(bc.amount_due,0)
    and not exists(
      select 1 from public.tenant_subscription_settlements s
      where s.billing_cycle_id=bc.id
    )
  order by
    case when bc.period_start=v_period_start then 0 else 1 end,
    bc.created_at desc,bc.id desc
  limit 1;

  if v_cycle.id is not null then
    v_period_start:=v_cycle.period_start;
    v_period_end:=v_cycle.period_end;
    v_amount:=v_cycle.amount_due;
    v_amount_paid:=coalesce(v_cycle.amount_paid,0);
  end if;

  v_days:=v_period_start-(v_now at time zone 'Asia/Bangkok')::date;

  select pr.* into v_request
  from public.tenant_subscription_payment_requests pr
  where pr.tenant_id=p_tenant_id
    and pr.status in ('pending','under_review')
    and coalesce(pr.metadata->>'kind','') not in ('ai_addon_payment','custom_quote_request')
  order by pr.created_at desc,pr.id desc
  limit 1;

  -- Verified evidence opens POS while awaiting an explicit IT decision.
  -- No three-day review timeout; IT rejection/revocation still locks immediately.
  v_provisional_active:=v_request.id is not null
    and v_request.status='under_review'
    and v_request.auto_check_status='passed'
    and v_request.provisional_access_granted_at is not null
    and v_request.provisional_access_revoked_at is null
    and not coalesce(v_lifecycle.access_locked,false);

  v_support:=v_now >= (v_expiry + interval '2 months')
    or coalesce(v_lifecycle.lock_reason,'') in (
      'subscription_payment_support_required',
      'subscription_payment_review_timeout',
      'subscription_payment_rejected'
    )
    ;

  if v_support then
    v_status:='support_required';
  elsif v_prepaid then
    v_status:='prepaid';
  elsif v_provisional_active then
    v_status:='provisional_review';
  elsif v_request.id is not null then
    v_status:=case when v_request.status='under_review' then 'under_review' else 'pending' end;
  elsif v_kind='trial' then
    v_status:=case
      when v_days < 0 then 'overdue'
      when v_days <= 7 then 'trial_due'
      else 'trial'
    end;
  else
    v_status:=case
      when v_days < 0 then 'overdue'
      when v_days = 0 then 'due'
      when v_days <= 7 then 'open'
      else 'upcoming'
    end;
  end if;

  v_self_service:=not v_support
    and not v_prepaid
    and v_request.id is null
    and (v_days between 0 and 7 or (v_days < 0 and v_now < v_expiry + interval '2 months'));

  return jsonb_build_object(
    'tenant_id',p_tenant_id,
    'kind',v_kind,
    'status',v_status,
    'payable_now',v_self_service,
    'self_service_payment_allowed',v_self_service,
    'support_required',v_support,
    'days_until_due',v_days,
    'due_at',(v_period_start::timestamp at time zone 'Asia/Bangkok'),
    'current_service_end',v_expiry,
    'next_period_start',v_period_start,
    'next_period_end',v_period_end,
    'billing_cycle_id',v_cycle.id,
    'amount_due',round(coalesce(v_amount,0),2),
    'amount_paid',round(coalesce(v_amount_paid,0),2),
    'outstanding',round(greatest(0,coalesce(v_amount,0)-coalesce(v_amount_paid,0)),2),
    'currency',coalesce(v_contract.currency,'THB'),
    'billing_interval',v_interval,
    'package_id',v_package.id,
    'package_code',v_package.code,
    'package_name',v_package.name,
    'contract_id',v_contract.id,
    'contract_status',v_contract.status,
    'lifecycle_status',v_lifecycle.lifecycle_status,
    'access_locked',coalesce(v_lifecycle.access_locked,false),
    'lock_reason',v_lifecycle.lock_reason,
    'grace_until',v_lifecycle.grace_until,
    'open_request_id',v_request.id,
    'open_request_status',v_request.status,
    'auto_check_status',v_request.auto_check_status,
    'provisional_access_granted_at',v_request.provisional_access_granted_at,
    'provisional_access_expires_at',v_request.provisional_access_expires_at,
    'provisional_access_active',v_provisional_active,
    'prepaid_activation',v_prepaid,
    'source',case when v_cycle.id is not null then 'automatic_billing_cycle' else 'derived_entitlement' end
  );
end;
$function$;
revoke all on function app.subscription_billing_due_state(uuid,timestamptz) from public,anon,authenticated,service_role;
-- Production definition md5 a4a506803d9fdbdff7a3102c47726ae0
CREATE OR REPLACE FUNCTION public.subscription_billing_due_state(p_tenant_id uuid, p_as_of timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app'
AS $function$
  select app.subscription_billing_due_state(p_tenant_id,p_as_of);
$function$;
revoke all on function public.subscription_billing_due_state(uuid,timestamptz) from public,anon,authenticated,service_role;
-- Production definition md5 a6761f2e16d2aa11cc9f2527054bdf59
CREATE OR REPLACE FUNCTION public.finance_accounting_check_actor(p_tenant uuid, p_branch uuid, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS(
    SELECT 1 FROM public.user_branch_roles r
      JOIN public.branches b ON b.id=r.branch_id AND b.tenant_id=r.tenant_id
      JOIN public.tenants t ON t.id=r.tenant_id
      JOIN public.users_profiles u ON u.id=r.user_id
    WHERE r.tenant_id=p_tenant AND r.branch_id=p_branch AND r.user_id=p_actor
      AND r.role::text='accountant' AND b.is_active AND t.is_active AND u.is_active
  ) THEN RAISE EXCEPTION 'finance_accounting_actor_forbidden' USING ERRCODE='42501'; END IF;
END;
$function$;
revoke all on function public.finance_accounting_check_actor(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Rehearse the financial-table constraints actually observed on Primary.
-- This overlay deliberately leaves other production table definitions unchanged.
alter table public.tenant_subscription_settlements
 add column if not exists verified_at timestamptz not null default now(),
 alter column payment_request_id set not null,alter column billing_cycle_id set not null,
 alter column package_id set not null,alter column billing_interval set not null,
 alter column amount_received set not null,alter column currency set not null,
 alter column bank_transaction_reference set not null,alter column bank_received_at set not null,
 alter column period_start set not null,alter column period_end set not null,
 alter column new_expiry set not null,alter column metadata set not null,
 add constraint fixture_settlement_amount check(amount_received>0),
 add constraint fixture_settlement_interval check(billing_interval in ('monthly','yearly')),
 add constraint fixture_settlement_dates check(period_end>period_start),
 add constraint fixture_settlement_expiry check(new_expiry>coalesce(previous_expiry,'-infinity'::timestamptz)),
 add constraint fixture_settlement_tenant_fk foreign key(tenant_id) references public.tenants(id) on delete restrict,
 add constraint fixture_settlement_package_fk foreign key(package_id) references public.subscription_packages(id) on delete restrict,
 add constraint fixture_settlement_request_fk foreign key(payment_request_id) references public.tenant_subscription_payment_requests(id) on delete restrict,
 add constraint fixture_settlement_cycle_fk foreign key(billing_cycle_id) references public.tenant_billing_cycles(id) on delete restrict;
alter table public.tenant_subscription_receipts
 add column if not exists document_version integer not null default 1,
 add column if not exists created_at timestamptz not null default now(),
 alter column settlement_id set not null,alter column payment_request_id set not null,
 alter column billing_cycle_id set not null,alter column receipt_number set not null,
 alter column issued_at set not null,alter column amount set not null,alter column currency set not null,
 alter column issuer_snapshot set not null,alter column customer_snapshot set not null,
 alter column package_snapshot set not null,alter column payment_snapshot set not null,
 add constraint fixture_receipt_amount check(amount>0),
 add constraint fixture_receipt_version check(document_version=1),
 add constraint fixture_receipt_cycle_unique unique(billing_cycle_id),
 add constraint fixture_receipt_tenant_fk foreign key(tenant_id) references public.tenants(id) on delete restrict,
 add constraint fixture_receipt_settlement_fk foreign key(settlement_id) references public.tenant_subscription_settlements(id) on delete restrict,
 add constraint fixture_receipt_request_fk foreign key(payment_request_id) references public.tenant_subscription_payment_requests(id) on delete restrict,
 add constraint fixture_receipt_cycle_fk foreign key(billing_cycle_id) references public.tenant_billing_cycles(id) on delete restrict;
create table public.tenant_subscription_receipt_annotations(
 receipt_id uuid primary key references public.tenant_subscription_receipts(id) on delete restrict,
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 correction_note text check(correction_note is null or char_length(correction_note)<=1000),
 voided_at timestamptz,voided_by uuid,updated_at timestamptz not null default now(),
 updated_by uuid,metadata jsonb not null default '{}'::jsonb
);
alter table public.tenant_subscription_receipt_annotations enable row level security;
revoke all on public.tenant_subscription_receipt_annotations from public,anon,authenticated,service_role;
-- Reproduce the split-FK gap against an existing synthetic paid receipt.
alter table public.tenant_subscription_receipts enable row level security;
do $split$
declare rid uuid;
begin
 select id into strict rid from public.tenant_subscription_receipts
 where payment_request_id='00000000-0000-0000-0000-000000000b11';
 begin
  insert into public.tenant_subscription_receipt_annotations(receipt_id,tenant_id,correction_note)
  values(rid,'00000000-0000-0000-0000-000000000002','Synthetic wrong tenant');
  raise exception 'RW_EXPECTED_SPLIT_FK_ROLLBACK';
 exception when others then if sqlerrm<>'RW_EXPECTED_SPLIT_FK_ROLLBACK' then raise;end if;end;
end $split$;
\i docs/sql/release/subscription-receipt-annotation-scope-candidate.sql

do $test$
declare
 t uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000011';
 a uuid:='00000000-0000-0000-0000-000000000031'; pkg uuid:='00000000-0000-0000-0000-000000000021';
 c uuid:='00000000-0000-0000-0000-000000000b41'; req uuid:='00000000-0000-0000-0000-000000000b42';
 start_day date:='2028-01-31'; end_day date:='2028-02-29'; due jsonb; result jsonb; sid uuid; rid uuid; zone text;
begin
 if app.billing_period_end_date(start_day,'monthly')<>end_day
    or app.billing_period_end_date(end_day,'yearly')<>date '2029-02-28' then raise exception 'RW_CALENDAR_BOUNDARY';end if;
 update public.tenant_subscription_contracts set ended_at=start_day::timestamp at time zone 'Asia/Bangkok',amount_per_cycle=100,billing_interval='monthly' where tenant_id=t and status='active';
 update public.tenant_data_lifecycle set subscription_expires_at=start_day::timestamp at time zone 'Asia/Bangkok' where tenant_id=t;
 insert into public.tenant_billing_cycles(id,tenant_id,package_id,period_start,period_end,amount_due,amount_paid,status,metadata)
 values(c,t,pkg,start_day,end_day,100,0,'open','{"source":"automatic_contract_cycle"}');
 insert into public.tenant_subscription_payment_requests(id,tenant_id,requested_package_id,status,metadata,request_type,currency,amount_reported)
 values(req,t,pkg,'under_review','{"kind":"payment_notice","billing_interval":"monthly","expected_amount":"100.00"}','renewal','THB',100);
 foreach zone in array array['UTC','Asia/Bangkok'] loop
  perform set_config('TimeZone',zone,true);
  begin
   due:=public.subscription_billing_due_state(t,start_day::timestamp at time zone 'Asia/Bangkok');
   if not(due @> jsonb_build_object('billing_cycle_id',c,'open_request_id',req,'next_period_start',start_day,'next_period_end',end_day,'amount_due',100)) then raise exception 'RW_CANONICAL_DUE_STATE';end if;
   result:=public.settle_subscription_payment(req,a,'SYNTHETIC-CANONICAL-'||zone,clock_timestamp(),100,'Fixture only');
   sid:=(result->>'settlement_id')::uuid;rid:=(result->>'receipt_id')::uuid;
   if not(result @> jsonb_build_object('already_settled',false,'period_start',start_day,'period_end',end_day))
    or not exists(select 1 from public.tenant_subscription_settlements where id=sid and billing_cycle_id=c and period_start=start_day and period_end=end_day and amount_received=100)
    or not exists(select 1 from public.tenant_subscription_receipts where id=rid and billing_cycle_id=c and package_snapshot->>'period_start'=start_day::text and package_snapshot->>'period_end'=end_day::text)
    or not exists(select 1 from public.tenant_billing_cycles where id=c and status='paid' and amount_paid=100) then raise exception 'RW_CANONICAL_SETTLEMENT';end if;
   if not(public.settle_subscription_payment(req,a,'SYNTHETIC-CANONICAL-'||zone,clock_timestamp(),100,'Fixture only') @> jsonb_build_object('already_settled',true,'settlement_id',sid,'receipt_id',rid)) then raise exception 'RW_CANONICAL_REPLAY';end if;

   -- Exact reviewed candidate already installed in the outer rollback transaction.
   begin
    insert into public.tenant_subscription_receipt_annotations(receipt_id,tenant_id,correction_note)
    values(rid,'00000000-0000-0000-0000-000000000002','Synthetic wrong tenant');
    raise exception 'EXPECTED_FAILURE';
   exception when foreign_key_violation then
    if not exists(select 1 from public.tenant_subscription_receipts where id=rid and tenant_id=t) then raise;end if;
   end;
   insert into public.tenant_subscription_receipt_annotations(receipt_id,tenant_id,correction_note,updated_by,metadata)
   values(rid,t,'Synthetic correction only',a,'{"receipt_snapshot_immutable":true,"settlement_immutable":true}');
   begin
    update public.tenant_subscription_receipt_annotations set tenant_id='00000000-0000-0000-0000-000000000002' where receipt_id=rid;
    raise exception 'EXPECTED_FAILURE';
   exception when foreign_key_violation then null;end;
   begin
    update public.tenant_subscription_receipt_annotations set correction_note=repeat('x',1001) where receipt_id=rid;
    raise exception 'EXPECTED_FAILURE';
   exception when check_violation then null;end;
   if not exists(select 1 from public.tenant_subscription_receipt_annotations where receipt_id=rid and tenant_id=t and correction_note='Synthetic correction only')
      or not exists(select 1 from public.tenant_subscription_receipts where id=rid and amount=100 and package_snapshot->>'period_start'=start_day::text)
      or not exists(select 1 from public.tenant_subscription_settlements where id=sid and amount_received=100 and period_start=start_day)
   then raise exception 'RW_ANNOTATION_SNAPSHOT_INTEGRITY';end if;
   if has_table_privilege('anon','public.tenant_subscription_receipt_annotations','insert')
      or has_table_privilege('authenticated','public.tenant_subscription_receipt_annotations','update')
      or has_table_privilege('service_role','public.tenant_subscription_receipt_annotations','delete')
   then raise exception 'RW_ANNOTATION_DORMANT_ACL';end if;
   raise notice 'RW FINANCIAL CONSTRAINT OVERLAY / ANNOTATION SPLIT FK GAP / SCOPED FK PASSED (%)',zone;
   raise exception 'RW_CANONICAL_EXPECTED_ROLLBACK';
  exception when others then if sqlerrm<>'RW_CANONICAL_EXPECTED_ROLLBACK' then raise;end if;end;
  if exists(select 1 from public.tenant_subscription_settlements where payment_request_id=req) or not exists(select 1 from public.tenant_billing_cycles where id=c and status='open' and amount_paid=0) then raise exception 'RW_CANONICAL_ROLLBACK';end if;
 end loop;
 -- Existing cashier/owner is not an accountant merely by being active.
 begin
  perform public.finance_accounting_check_actor(t,b,a);
  raise exception 'EXPECTED_FAILURE';
 exception when sqlstate '42501' then if sqlerrm<>'finance_accounting_actor_forbidden' then raise;end if;end;
 -- Exercise the actual guard using a synthetic role change only in rollback.
 update public.user_branch_roles set role='accountant' where tenant_id=t and branch_id=b and user_id=a;
 if not found then raise exception 'RW_ACCOUNTANT_FIXTURE_ROLE_MISSING';end if;
 perform public.finance_accounting_check_actor(t,b,a);
 begin
  perform public.finance_accounting_check_actor(t,'00000000-0000-0000-0000-000000000bad',a);
  raise exception 'EXPECTED_FAILURE';
 exception when sqlstate '42501' then if sqlerrm<>'finance_accounting_actor_forbidden' then raise;end if;end;
 update public.users_profiles set is_active=false where id=a;
 begin
  perform public.finance_accounting_check_actor(t,b,a);
  raise exception 'EXPECTED_FAILURE';
 exception when sqlstate '42501' then if sqlerrm<>'finance_accounting_actor_forbidden' then raise;end if;end;
 if has_function_privilege('anon','public.finance_accounting_check_actor(uuid,uuid,uuid)','execute')
 or has_function_privilege('authenticated','public.finance_accounting_check_actor(uuid,uuid,uuid)','execute')
 then raise exception 'RW_FISCAL_ACTOR_ACL';end if;
end $test$;
rollback;
do $rollback_check$ begin
 if to_regclass('public.tenant_subscription_receipt_annotations') is not null
 or exists(select 1 from pg_constraint where conrelid='public.tenant_subscription_receipts'::regclass and conname='rw_receipt_tenant_identity_candidate')
 then raise exception 'RW_ANNOTATION_MIGRATION_ROLLBACK_FAILED';end if;
end $rollback_check$;
select 'RW ANNOTATION MIGRATION FILE / SCOPED FK / ROLLBACK PASSED';
select 'RW CANONICAL DUE STATE / UTC BANGKOK LEAP MONTH / ACCOUNTANT AUTHORIZATION PASSED (SYNTHETIC)';
SQL
