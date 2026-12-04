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
register "$cancel_req"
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
