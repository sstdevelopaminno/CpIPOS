#!/usr/bin/env bash
# Independent release gate: exact #862 worker + current expense/receipt SQL, synthetic records only.
# IMPORTANT: this must run only against a fresh disposable CI PostgreSQL service.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${PGHOST:-}" == 127.0.0.1 && "${PGDATABASE:-}" == pos118_combined_test && "${PGUSER:-}" == postgres ]] || { echo 'NOT_A_DISPOSABLE_CI_DATABASE' >&2; exit 2; }
root="$(cd "$(dirname "$0")/../.." && pwd)"
midnight="$root/.pos118-midnight-reference"
[[ "$(git -C "$midnight" rev-parse HEAD)" == e5797a85533f27fb5d0eebb5c68128a99f1c4357 ]] || { echo 'WRONG_MIDNIGHT_REFERENCE' >&2; exit 2; }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export PGOPTIONS='-c statement_timeout=15000 -c lock_timeout=10000'
db(){ stdbuf -oL -eL psql -X -qAt -v ON_ERROR_STOP=1 "$@"; }
[[ "$(db -c 'SELECT current_database()')" == pos118_combined_test ]] || exit 2
[[ "$(db -c "SELECT to_regclass('public.shifts') IS NULL")" == t ]] || { echo 'DATABASE_NOT_EMPTY'; exit 2; }
# Reuse the exact source fixture's original close/variance guard and choice-rate trigger.
awk '/^\\ir /{exit} {print}' "$midnight/scripts/sql/pos118-midnight-shift-synthetic.sql" > "$tmp/reference-schema.sql"
grep -q 'create trigger trg_shifts_close_guard' "$tmp/reference-schema.sql"
db -f "$tmp/reference-schema.sql"
db -f "$root/scripts/sql/pos118-combined-shift-security.fixture.sql"
db -f "$midnight/supabase/migrations/20261225035630_pos118_midnight_shift_worker_v1.sql"
db -f "$root/docs/sql/drafts/20261225_pos118_shift_expenses_receipt_mode.sql"
# Pre-activation rollback rehearsal (empty candidate tables only). Verify the
# existing shift guard and midnight writer fence are not removed, then reinstall.
db -f "$root/docs/sql/drafts/pos118_shift_features_pre_activation_rollback.sql"
[[ "$(db -c "SELECT to_regclass('public.pos118_shift_expenses') IS NULL AND to_regclass('public.pos118_receipt_decisions') IS NULL AND to_regprocedure('app.pos118_snapshot_settlement_fence_v1()') IS NULL AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='trg_shifts_close_guard') AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='a0_pos118_midnight_orders_fence')")" == t ]]
printf 'PASS pre-activation install and rollback preserves prior guards\n'
db -f "$root/docs/sql/drafts/20261225_pos118_shift_expenses_receipt_mode.sql"
db -f "$root/docs/sql/drafts/pos118_receipt_tender_reconcile_20261227.sql"
db -f "$root/docs/sql/drafts/pos118_expense_edit_20261227.sql"
db -f "$root/scripts/sql/pos118-combined-shift-security.seed.sql"
tenant=81c69db0-930a-4312-9319-80fcf61b4449
branch=98845064-c288-42ad-bf7c-80185e40c90b
device=03af6b52-18e3-4a55-a480-8d10ba51d354
staff=00000000-0000-0000-0000-000000000001
owner=00000000-0000-0000-0000-000000000002
ss=00000000-0000-0000-0000-000000000020
os=00000000-0000-0000-0000-000000000021
# A past Bangkok business day makes the cutoff test independent of runner timezone.
day="$(db -c "SELECT (date_trunc('day',now() AT TIME ZONE 'Asia/Bangkok')-interval '2 days')::date")"
next_day="$(db -c "SELECT ('$day'::date+1)::text")"
opened="$day 08:00+07"
before="$day 09:00+07"
close_at="$day 20:00+07"
after="$next_day 00:05+07"
failures=0
check(){ local label="$1" actual="$2" expected="$3"; if [[ "$actual" == "$expected" ]]; then printf 'PASS %s\n' "$label"; else printf 'FAIL %s (expected %s, got %s)\n' "$label" "$expected" "$actual"; failures=$((failures+1)); fi; }
# Distinct fixtures within one exact-scope terminal; cleanups are disposable only.
reset_case(){
  db -c "TRUNCATE public.pos118_shift_expenses,public.pos118_receipt_decisions,public.pos118_receipt_setting,public.print_jobs,public.pos_sessions,public.orders,public.payments,public.shifts,public.manager_pin_approvals,public.audit_logs,public.table_bill_sessions,public.table_qr_orders,public.pos_payment_intents;" >/dev/null
}
shift=11000000-0000-0000-0000-000000000001
order=22000000-0000-0000-0000-000000000001
pay=33000000-0000-0000-0000-000000000001
expense=44000000-0000-0000-0000-000000000001
approval=55000000-0000-0000-0000-000000000001
new_case(){
  reset_case
  db -c "INSERT INTO public.shifts(id,tenant_id,branch_id,device_code,status,opened_at,opening_cash,opened_by) VALUES ('$shift','$tenant','$branch','POS-118','open','$opened',100,'$staff');
  INSERT INTO public.pos_sessions(id,tenant_id,branch_id,device_id,device_code,shift_id,status,user_id,role,expires_at) VALUES
  ('$ss','$tenant','$branch','$device','POS-118','$shift','active','$staff','staff',now()+interval '1 hour'),
  ('$os','$tenant','$branch','$device','POS-118','$shift','active','$owner','owner',now()+interval '1 hour');" >/dev/null
}
queued_order(){ db -c "INSERT INTO public.orders(id,tenant_id,branch_id,shift_id,status,order_type,grand_total,total_amount,paid_total,created_at) VALUES ('$order','$tenant','$branch','$shift','queued','takeaway',200,200,0,'$before');" >/dev/null; }
payment_sql(){ printf "INSERT INTO public.payments(id,tenant_id,branch_id,order_id,shift_id,status,created_at,amount,method,received_by) VALUES ('%s','%s','%s','%s',NULL,'paid','%s',200,'cash','%s'); UPDATE public.orders SET status='completed',paid_total=200,payment_completed_at='%s' WHERE id='%s';\n" "$pay" "$tenant" "$branch" "$order" "$1" "$staff" "$1" "$order"; }
close_sql(){ printf "UPDATE public.shifts SET status='closed',closed_at='%s',actual_cash=%s,expected_cash=%s,metadata=jsonb_build_object('closed_via','pos_session_gate') WHERE id='%s' AND status='open';\n" "$close_at" "$1" "$1" "$shift"; }
start_tx(){
  # First transaction signals only after its SQL succeeds, then holds the DB lock.
  local label="$1" sql="$2"
  { printf 'BEGIN;\n%s\n' "$sql"; printf '\\echo READY\nSELECT pg_sleep(2);\nCOMMIT;\n'; } > "$tmp/$label.sql"
  db -f "$tmp/$label.sql" > "$tmp/$label.log" 2>&1 &
  tx_pid=$!
  for _ in $(seq 1 100); do
    if grep -qx READY "$tmp/$label.log"; then return 0; fi
    if ! kill -0 "$tx_pid" 2>/dev/null; then wait "$tx_pid" || true; return 1; fi
    sleep .05
  done
  echo "Timed out waiting for $label"; kill "$tx_pid" 2>/dev/null || true; wait "$tx_pid" || true; exit 2
}
finish_tx(){ wait "$tx_pid" || { cat "$tmp/$1.log"; exit 2; }; }
try_tx(){ local label="$1" sql="$2"; if db -c "BEGIN; $sql COMMIT;" >"$tmp/$label.log" 2>&1; then echo accepted; else echo rejected; fi; }
# ACL and exact session checks against the real candidate RPCs.
new_case
check 'anon/authenticated cannot execute expense or receipt RPC' "$(db -c "SELECT NOT has_function_privilege('anon','public.pos118_shift_expenses_v1(uuid,uuid,text,uuid,text,numeric,numeric,text)','execute') AND NOT has_function_privilege('authenticated','public.pos118_receipt_decision_v1(uuid,uuid,text,numeric,numeric)','execute') AND NOT has_table_privilege('authenticated','public.pos118_receipt_decisions','select')")" t
check 'staff cannot set receipt mode' "$(try_tx staff_set "SET ROLE service_role; SELECT public.pos118_receipt_mode_v1('$ss','manual');")" rejected
db -c "UPDATE public.pos_sessions SET device_code='POS-119' WHERE id='$ss';" >/dev/null
check 'wrong device cannot access POS118 expense ledger' "$(try_tx wrong_device "SET ROLE service_role; SELECT public.pos118_shift_expenses_v1('$ss');")" rejected
db -c "UPDATE public.pos_sessions SET device_code='POS-118' WHERE id='$ss'; UPDATE public.tenant_data_lifecycle SET access_locked=true WHERE tenant_id='$tenant';" >/dev/null
check 'locked tenant denied' "$(try_tx locked_tenant "SET ROLE service_role; SELECT public.pos118_receipt_mode_v1('$os');")" rejected
db -c "UPDATE public.tenant_data_lifecycle SET access_locked=false WHERE tenant_id='$tenant';" >/dev/null
# 1: Payment commits first, hold row lock, close must see all paid cash.
new_case; queued_order
start_tx payment_first "$(payment_sql "$before")" || { cat "$tmp/payment_first.log"; exit 2; }
res="$(try_tx close_second "$(close_sql 300)")"; finish_tx payment_first
check 'payment first -> close observes committed 200 cash' "$res/$(db -c "SELECT status||'/'||coalesce(((metadata->'pos118_expense_close_v1'->>'net_cash')::numeric=300)::text,'none') FROM shifts WHERE id='$shift'")" 'accepted/closed/true'
# 2: Manual close wins. A take-away order is pending (old shared guard only checks dine-in).
# A safe implementation must reject the close, or reject the later payment; never both succeed.
new_case; queued_order
if start_tx manual_close_first "$(close_sql 100)"; then
  res="$(try_tx late_cash "$(payment_sql "$before")")"; finish_tx manual_close_first
  check 'manual close first -> stale payment cannot commit' "$res" rejected
else
  check 'manual close refused with unresolved takeaway' "$(db -c "SELECT status FROM shifts WHERE id='$shift'")" open
  check 'manual close reports unresolved settlement' "$(grep -c POS118_SHIFT_UNRECONCILED "$tmp/manual_close_first.log")" 1
fi
# 2b: Close wins on an empty shift. Stale new order must wait then fail.
new_case
start_tx empty_manual_close "$(close_sql 100)" || { cat "$tmp/empty_manual_close.log"; exit 2; }
res="$(try_tx stale_order "INSERT INTO public.orders(id,tenant_id,branch_id,shift_id,status,order_type,grand_total,total_amount,paid_total,created_at) VALUES ('$order','$tenant','$branch','$shift','queued','takeaway',200,200,0,'$before');")"
finish_tx empty_manual_close
check 'manual close -> stale new order denied' "$res/$(db -c "SELECT count(*) FROM orders WHERE shift_id='$shift'")" rejected/0
check 'stale new order rejected by finalized snapshot fence' "$(grep -c POS118_FINALIZED_SHIFT_SETTLEMENT "$tmp/stale_order.log")" 1
# 2c: Existing completed order and payments cannot be changed after manual close.
new_case; queued_order
db -c "BEGIN; $(payment_sql "$before") COMMIT;" >/dev/null
start_tx paid_manual_close "$(close_sql 300)" || { cat "$tmp/paid_manual_close.log"; exit 2; }
res="$(try_tx duplicate_payment "INSERT INTO public.payments(id,tenant_id,branch_id,order_id,shift_id,status,created_at,amount,method,received_by) VALUES(gen_random_uuid(),'$tenant','$branch','$order',NULL,'paid','$before',200,'cash','$staff');")"
finish_tx paid_manual_close
check 'manual close -> late payment linked by nullable shift_id denied' "$res/$(db -c "SELECT count(*) FROM payments WHERE order_id='$order'")" rejected/1
check 'late payment rejected by finalized snapshot fence' "$(grep -c POS118_FINALIZED_SHIFT_SETTLEMENT "$tmp/duplicate_payment.log")" 1
# The corrected sales-list transaction also rejects a finalized manual shift
# before changing the order or deleting the nullable-shift tender.
original_order="$(db -c "SELECT md5(row_to_json(o)::text) FROM orders o WHERE id='$order'")"
original_tender="$(db -c "SELECT md5(row_to_json(p)::text) FROM payments p WHERE id='$pay'")"
check 'finalized sales-list RPC rejects historical correction' "$(try_tx historical_sale_edit "SET LOCAL ROLE service_role; SELECT public.pos118_edit_sales_record_tx_v1('$order','$shift','$owner',null,'paid','bank_transfer','must not mutate');")" rejected
check 'finalized historical RPC rejection is explicit' "$(grep -c POS118_FINALIZED_SHIFT_SETTLEMENT "$tmp/historical_sale_edit.log")" 1
check 'historical order preserved byte-for-byte' "$(db -c "SELECT md5(row_to_json(o)::text) FROM orders o WHERE id='$order'")" "$original_order"
check 'historical tender preserved byte-for-byte' "$(db -c "SELECT md5(row_to_json(p)::text) FROM payments p WHERE id='$pay'")" "$original_tender"
check 'finalized tender amount cannot change' "$(try_tx edit_tender "UPDATE payments SET amount=999 WHERE id='$pay';")" rejected
check 'finalized order total cannot change' "$(try_tx edit_order "UPDATE orders SET grand_total=999 WHERE id='$order';")" rejected
check 'idempotent no-op financial update remains allowed' "$(try_tx noop_order "UPDATE orders SET paid_total=paid_total WHERE id='$order';")" accepted
check 'finalized shift cutoff and identity cannot change' "$(try_tx edit_shift "UPDATE shifts SET opened_at=opened_at-interval '1 hour' WHERE id='$shift';")" rejected
# 3: Midnight worker wins. The real #862 fence must reject a late order+payment.
new_case
start_tx midnight_first "SELECT app.pos118_midnight_shift_candidate_v1();" || { cat "$tmp/midnight_first.log"; exit 2; }
res="$(try_tx midnight_late "INSERT INTO public.orders(id,tenant_id,branch_id,shift_id,status,order_type,grand_total,total_amount,paid_total,created_at) VALUES ('$order','$tenant','$branch','$shift','queued','takeaway',200,200,0,'$before'); $(payment_sql "$before")")"; finish_tx midnight_first
check 'midnight close -> stale order/payment denied' "$res/$(db -c "SELECT status FROM shifts WHERE id='$shift'")" rejected/closed
check 'midnight close -> no fabricated cash count' "$(db -c "SELECT expected_cash IS NULL AND actual_cash IS NULL AND (metadata->'pos118_expense_close_v1'->>'net_cash')::numeric=100 FROM shifts WHERE id='$shift'")" t
# 4: Payment after Bangkok day boundary must not silently vanish from manual close.
new_case; queued_order
db -c "BEGIN; $(payment_sql "$after") COMMIT; INSERT INTO public.manager_pin_approvals VALUES ('$approval','shift_close_override','shifts','$shift',now()+interval '1 hour');" >/dev/null
res="$(try_tx overdue_manual "UPDATE shifts SET status='closed',closed_at='$after',actual_cash=300,expected_cash=300,close_override_approval_id='$approval',metadata=jsonb_build_object('closed_via','pos_session_gate') WHERE id='$shift';")"
if [[ "$res" == rejected ]]; then
  check 'overdue close refuses unresolved cutoff cash' "$(db -c "SELECT status FROM shifts WHERE id='$shift'")" open
else
  check 'overdue manual close accounts for all 200 paid cash' "$(db -c "SELECT (metadata->'pos118_expense_close_v1'->>'net_cash')::numeric=300 FROM shifts WHERE id='$shift'")" t
  check 'manual snapshot cutoff includes the post-midnight tender' "$(db -c "SELECT (metadata->'pos118_expense_close_v1'->>'cutoff_at')::timestamptz >= '$after'::timestamptz FROM shifts WHERE id='$shift'")" t
fi
# Overdue manual close must actually succeed with fully reconciled cash, not
# merely reject every late settlement. The earlier security gate's weaker
# alternative remains, but this stronger check verifies accounting usability.
check 'reconciled overdue manual close succeeds' "$res" accepted
# 4b: Auto close must leave post-midnight paid evidence open for manual reconciliation.
new_case; queued_order
db -c "BEGIN; $(payment_sql "$after") COMMIT;" >/dev/null
check 'automatic midnight close skips late tender' "$(db -c "SELECT app.pos118_midnight_shift_candidate_v1();")/$(db -c "SELECT status FROM shifts WHERE id='$shift'")" 0/open
# 5: Expense commits first, close waits; expense exactly once in snapshot.
new_case
start_tx expense_first "SET LOCAL ROLE service_role; SELECT public.pos118_shift_expenses_v1('$ss','$shift','add','$expense','ice',1,25);" || { cat "$tmp/expense_first.log"; exit 2; }
res="$(try_tx close_after_expense "$(close_sql 75)")"; finish_tx expense_first
check 'expense first -> serialized close counts expense once' "$res/$(db -c "SELECT (metadata->'pos118_expense_close_v1'->>'net_cash')::numeric=75 AND (metadata->'pos118_expense_close_v1'->>'expense_total')::numeric=25 FROM shifts WHERE id='$shift'")" accepted/t
# 6: Close wins; late expense must be rejected.
new_case
start_tx close_first_expense "$(close_sql 100)" || { cat "$tmp/close_first_expense.log"; exit 2; }
res="$(try_tx late_expense "SET LOCAL ROLE service_role; SELECT public.pos118_shift_expenses_v1('$ss','$shift','add','$expense','ice',1,25);")"; finish_tx close_first_expense
check 'close first -> late expense rejected' "$res" rejected
# 7: First receipt decision must commit with payment, before shift close clears
# the session. A changed setting is for future sales, not this paid bill.
new_case; queued_order
db -c "SET ROLE service_role; SELECT public.pos118_receipt_mode_v1('$os','manual'); RESET ROLE; BEGIN; $(payment_sql "$before") COMMIT;" >/dev/null
check 'manual receipt decision persisted at payment commit' "$(db -c "SELECT mode FROM public.pos118_receipt_decisions WHERE order_id='$order'")" manual
db -c "SET ROLE service_role; SELECT public.pos118_receipt_mode_v1('$os','automatic'); RESET ROLE; $(close_sql 300) UPDATE pos_sessions SET shift_id=NULL WHERE shift_id='$shift';" >/dev/null
check 'manual receipt resolve survives session clear and setting change' "$(db -c "SET ROLE service_role; SELECT public.pos118_receipt_decision_v1('$ss','$order','resolve',250,50)->>'mode';")" manual
check 'another cashier cannot claim closed-shift manual receipt' "$(try_tx wrong_cashier "SET ROLE service_role; SELECT public.pos118_receipt_decision_v1('$os','$order','claim');")" rejected
check 'original cashier can claim recent closed-shift manual receipt once' "$(db -c "SET ROLE service_role; SELECT public.pos118_receipt_decision_v1('$ss','$order','claim')->>'mode';")" manual
check 'closed-shift manual receipt cannot be claimed twice' "$(try_tx duplicate_claim "SET ROLE service_role; SELECT public.pos118_receipt_decision_v1('$ss','$order','claim');")" rejected
new_case; queued_order
db -c "BEGIN; $(payment_sql "$before") COMMIT; $(close_sql 300) UPDATE pos_sessions SET shift_id=NULL WHERE shift_id='$shift';" >/dev/null
check 'automatic receipt resolve survives session clear' "$(db -c "SET ROLE service_role; SELECT public.pos118_receipt_decision_v1('$ss','$order','resolve',200,0)->>'mode';")" automatic
# 7b: P2 authorized sales correction reconciles only tender presentation.
# Keep mode, original cashier, created timestamp and already-claimed receipt history.
new_case; queued_order
db -c "SET ROLE service_role; SELECT public.pos118_receipt_mode_v1('$os','manual'); RESET ROLE; BEGIN; $(payment_sql "$before") COMMIT; SET ROLE service_role; SELECT public.pos118_receipt_decision_v1('$ss','$order','resolve',250,50); SELECT public.pos118_receipt_mode_v1('$os','automatic');" >/dev/null
receipt_identity="$(db -c "SELECT md5(ROW(mode,user_id,created_at,shift_id)::text) FROM public.pos118_receipt_decisions WHERE order_id='$order'")"
check 'cash receipt before correction' "$(db -c "SELECT method||'/'||cash_received||'/'||change_amount FROM public.pos118_receipt_decisions WHERE order_id='$order'")" cash/250/50
check 'authorized cash-to-transfer edit commits' "$(try_tx edit_cash_transfer "SET LOCAL ROLE service_role; SELECT public.pos118_edit_sales_record_tx_v1('$order','$shift','$owner',null,'paid','bank_transfer','correct tender');")" accepted
check 'corrected manual claim returns transfer and no stale cash' "$(db -c "SET ROLE service_role; SELECT concat_ws('/',x->>'mode',x->>'method',(x->>'cash_received' IS NULL)::text,(x->>'change_amount' IS NULL)::text) FROM public.pos118_receipt_decision_v1('$os','$order','claim') x;")" manual/bank_transfer/true/true
check 'decision identity and first mode unchanged' "$(db -c "SELECT md5(ROW(mode,user_id,created_at,shift_id)::text) FROM public.pos118_receipt_decisions WHERE order_id='$order'")" "$receipt_identity"
claim_identity="$(db -c "SELECT md5(ROW(manual_claimed_at,manual_claimed_by)::text) FROM public.pos118_receipt_decisions WHERE order_id='$order' AND manual_claimed_at IS NOT NULL AND manual_claimed_by='$owner'")"
[[ -n "$claim_identity" ]] || { echo 'missing claim history'; exit 2; }
check 'authorized transfer-to-cash edit commits' "$(try_tx edit_transfer_cash "SET LOCAL ROLE service_role; SELECT public.pos118_edit_sales_record_tx_v1('$order','$shift','$owner',null,'paid','cash','correct tender again');")" accepted
check 'corrected cash presentation is current' "$(db -c "SELECT method||'/'||cash_received||'/'||change_amount FROM public.pos118_receipt_decisions WHERE order_id='$order'")" cash/200/0
check 'claim timestamp and claimant preserved' "$(db -c "SELECT md5(ROW(manual_claimed_at,manual_claimed_by)::text) FROM public.pos118_receipt_decisions WHERE order_id='$order'")" "$claim_identity"
check 'correction never enables duplicate manual receipt' "$(try_tx corrected_duplicate_claim "SET ROLE service_role; SELECT public.pos118_receipt_decision_v1('$os','$order','claim');")" rejected
check 'correction creates no print jobs' "$(db -c "SELECT count(*) FROM public.print_jobs")" 0
# A failed replacement must roll back the order, tender and decision together.
old_decision="$(db -c "SELECT md5(row_to_json(d)::text) FROM public.pos118_receipt_decisions d WHERE order_id='$order'")"
old_order="$(db -c "SELECT md5(row_to_json(o)::text) FROM public.orders o WHERE id='$order'")"
old_payment="$(db -c "SELECT md5(row_to_json(p)::text) FROM public.payments p WHERE order_id='$order'")"
db -c "ALTER TABLE public.payments ADD CONSTRAINT p2_test_no_transfer CHECK(method<>'bank_transfer');" >/dev/null
check 'failed replacement tender rolls back' "$(try_tx p2_failed_transfer "SET LOCAL ROLE service_role; SELECT public.pos118_edit_sales_record_tx_v1('$order','$shift','$owner',null,'paid','bank_transfer','must roll back');")" rejected
db -c "ALTER TABLE public.payments DROP CONSTRAINT p2_test_no_transfer;" >/dev/null
check 'failed edit preserves decision byte-for-byte' "$(db -c "SELECT md5(row_to_json(d)::text) FROM public.pos118_receipt_decisions d WHERE order_id='$order'")" "$old_decision"
check 'failed edit preserves order byte-for-byte' "$(db -c "SELECT md5(row_to_json(o)::text) FROM public.orders o WHERE id='$order'")" "$old_order"
check 'failed edit preserves tender byte-for-byte' "$(db -c "SELECT md5(row_to_json(p)::text) FROM public.payments p WHERE order_id='$order'")" "$old_payment"
# Reopen invalidates obsolete cash amounts. Re-settlement with a different tender
# must reconcile the retained first mode; same-method cash can resolve fresh amounts.
new_case; queued_order
db -c "SET ROLE service_role; SELECT public.pos118_receipt_mode_v1('$os','manual'); RESET ROLE; BEGIN; $(payment_sql "$before") COMMIT; SET ROLE service_role; SELECT public.pos118_receipt_decision_v1('$ss','$order','resolve',250,50); SELECT public.pos118_receipt_mode_v1('$os','automatic');" >/dev/null
check 'reopening removes old cash amounts' "$(try_tx reopen_receipt "SET LOCAL ROLE service_role; SELECT public.pos118_edit_sales_record_tx_v1('$order','$shift','$owner',null,'open','unpaid','reopen');")/$(db -c "SELECT (cash_received IS NULL AND change_amount IS NULL)::text FROM public.pos118_receipt_decisions WHERE order_id='$order'")" accepted/true
check 'unpaid reopened order cannot claim receipt' "$(try_tx reopened_claim "SET ROLE service_role; SELECT public.pos118_receipt_decision_v1('$os','$order','claim');")" rejected
db -c "BEGIN; $(payment_sql "$before" | sed "s/'cash'/'bank_transfer'/") COMMIT;" >/dev/null
check 'new transfer settlement keeps first mode, refreshes method' "$(db -c "SET ROLE service_role; SELECT concat_ws('/',x->>'mode',x->>'method',(x->>'cash_received' IS NULL)::text,(x->>'change_amount' IS NULL)::text) FROM public.pos118_receipt_decision_v1('$ss','$order','read') x;")" manual/bank_transfer/true/true
check 'reopen again succeeds' "$(try_tx reopen_transfer "SET LOCAL ROLE service_role; SELECT public.pos118_edit_sales_record_tx_v1('$order','$shift','$owner',null,'open','unpaid','reopen transfer');")" accepted
db -c "BEGIN; $(payment_sql "$before") COMMIT;" >/dev/null
check 'new cash settlement resolves fresh amounts' "$(db -c "SET ROLE service_role; SELECT concat_ws('/',x->>'mode',x->>'method',x->>'cash_received',x->>'change_amount') FROM public.pos118_receipt_decision_v1('$ss','$order','resolve',300,100) x;")" manual/cash/300/100
check 'same-method correction sets current cash presentation' "$(try_tx same_cash "SET LOCAL ROLE service_role; SELECT public.pos118_edit_sales_record_tx_v1('$order','$shift','$owner',null,'paid','cash','correct same cash');")/$(db -c "SELECT cash_received||'/'||change_amount FROM public.pos118_receipt_decisions WHERE order_id='$order'")" accepted/200/0

# Expense corrections preserve the original row, are atomic, idempotent and share the close lock.
replacement=44000000-0000-0000-0000-000000000002
second_replacement=44000000-0000-0000-0000-000000000003
edit_sig='public.pos118_shift_expense_edit_v1(uuid,uuid,uuid,uuid,text,numeric,numeric,text)'
check 'expense edit is service-only' "$(db -c "SELECT NOT has_function_privilege('anon','$edit_sig','execute') AND NOT has_function_privilege('authenticated','$edit_sig','execute') AND has_function_privilege('service_role','$edit_sig','execute')")" t
edit_sql(){ printf "SET LOCAL ROLE service_role; SELECT public.pos118_shift_expense_edit_v1('%s','%s','%s','%s','ice corrected',2,%s,'quantity correction');" "$1" "$shift" "$expense" "$2" "$3"; }
add_expense(){ db -c "SET ROLE service_role; SELECT public.pos118_shift_expenses_v1('$ss','$shift','add','$expense','ice',1,25);" >/dev/null; }
new_case; add_expense
original_identity="$(db -c "SELECT md5(ROW(id,created_by,detail,quantity,amount,created_at)::text) FROM public.pos118_shift_expenses WHERE id='$expense'")"
check 'staff cannot edit expense' "$(try_tx staff_edit "$(edit_sql "$ss" "$replacement" 40)")" rejected
db -c "UPDATE public.pos_sessions SET device_code='POS-119' WHERE id='$os';" >/dev/null
check 'wrong terminal cannot edit expense' "$(try_tx wrong_device_edit "$(edit_sql "$os" "$replacement" 40)")" rejected
db -c "UPDATE public.pos_sessions SET device_code='POS-118' WHERE id='$os';" >/dev/null
check 'owner can correct expense' "$(try_tx owner_expense_edit "$(edit_sql "$os" "$replacement" 40)")" accepted
check 'correction keeps original identity and amount' "$(db -c "SELECT md5(ROW(id,created_by,detail,quantity,amount,created_at)::text) FROM public.pos118_shift_expenses WHERE id='$expense'")" "$original_identity"
check 'correction records original void and one active replacement' "$(db -c "SELECT count(*)=2 AND count(*) FILTER(WHERE voided_at IS NULL)=1 AND sum(amount) FILTER(WHERE voided_at IS NULL)=40 AND bool_and(created_at IS NOT NULL) FROM public.pos118_shift_expenses WHERE shift_id='$shift'")" t
check 'duplicate edit request returns without extra rows' "$(try_tx retry_edit "$(edit_sql "$os" "$replacement" 40)")/$(db -c "SELECT count(*) FROM public.pos118_shift_expenses WHERE shift_id='$shift'")" accepted/2
check 'changed payload or different replacement cannot reuse original' "$(try_tx edit_id_conflict "$(edit_sql "$os" "$replacement" 41)")/$(try_tx edit_second_conflict "$(edit_sql "$os" "$second_replacement" 41)")" rejected/rejected
check 'close deducts corrected expense only' "$(try_tx close_corrected "$(close_sql 60)")/$(db -c "SELECT (metadata->'pos118_expense_close_v1'->>'expense_total')::numeric=40 AND expected_cash=60 FROM shifts WHERE id='$shift'")" accepted/t
check 'closed history cannot be corrected' "$(try_tx edit_historical "$(edit_sql "$os" "$replacement" 40)")" rejected
new_case; add_expense
db -c "UPDATE public.user_branch_roles SET role='manager' WHERE user_id='$owner'; UPDATE public.pos_sessions SET role='manager' WHERE id='$os';" >/dev/null
check 'manager can correct expense' "$(try_tx manager_edit "$(edit_sql "$os" "$replacement" 35)")" accepted
check 'manager can void replacement and remove deduction' "$(try_tx manager_void "SET LOCAL ROLE service_role; SELECT public.pos118_shift_expenses_v1('$os','$shift','void','$replacement',NULL,NULL,NULL,'cancelled');")/$(db -c "SELECT count(*) FROM public.pos118_shift_expenses WHERE shift_id='$shift' AND voided_at IS NULL")" accepted/0
db -c "UPDATE public.user_branch_roles SET role='owner' WHERE user_id='$owner'; UPDATE public.pos_sessions SET role='owner' WHERE id='$os';" >/dev/null
new_case; add_expense
# Force replacement INSERT failure after the original void to verify transactional rollback.
db -c "ALTER TABLE public.pos118_shift_expenses ADD CONSTRAINT expense_edit_test_no_77 CHECK(amount<>77);" >/dev/null
check 'failed replacement rolls original void back' "$(try_tx edit_failed "$(edit_sql "$os" "$replacement" 77)")/$(db -c "SELECT count(*)=1 AND bool_and(voided_at IS NULL AND amount=25) FROM public.pos118_shift_expenses WHERE shift_id='$shift'")" rejected/t
db -c "ALTER TABLE public.pos118_shift_expenses DROP CONSTRAINT expense_edit_test_no_77;" >/dev/null
# The cap is immutable and the original must remain valid if an edit is rejected.
new_case; add_expense
db -c "SET ROLE service_role; INSERT INTO public.pos118_shift_expenses(id,tenant_id,branch_id,shift_id,created_by,detail,quantity,amount) SELECT gen_random_uuid(),'$tenant','$branch','$shift','$staff','cap fixture',1,1 FROM generate_series(1,499);" >/dev/null
check 'full ledger rejects replacement and leaves original active' "$(try_tx full_edit "$(edit_sql "$os" "$replacement" 40)")/$(db -c "SELECT count(*)=500 AND count(*) FILTER(WHERE voided_at IS NULL)=500 AND sum(amount)=524 FROM public.pos118_shift_expenses WHERE shift_id='$shift'")" rejected/t
check 'full ledger rejection is explicit' "$(grep -c POS118_EXPENSE_LIMIT "$tmp/full_edit.log")" 1
new_case; add_expense
start_tx edit_first "$(edit_sql "$os" "$replacement" 40)" || { cat "$tmp/edit_first.log"; exit 2; }
res="$(try_tx close_after_edit "$(close_sql 60)")"; finish_tx edit_first
check 'edit wins lock -> close counts corrected amount once' "$res/$(db -c "SELECT (metadata->'pos118_expense_close_v1'->>'expense_total')::numeric=40 AND expected_cash=60 FROM shifts WHERE id='$shift'")" accepted/t
new_case; add_expense
start_tx close_first_edit "$(close_sql 75)" || { cat "$tmp/close_first_edit.log"; exit 2; }
res="$(try_tx late_edit "$(edit_sql "$os" "$replacement" 40)")"; finish_tx close_first_edit
check 'close wins lock -> late edit cannot change closed cash' "$res/$(db -c "SELECT count(*) FROM public.pos118_shift_expenses WHERE shift_id='$shift'")/$(db -c "SELECT expected_cash=75 FROM shifts WHERE id='$shift'")" rejected/1/t

# Branch-local other device and different tenant with identical terminal label:
# no new snapshot or immutability restriction for these scopes.
new_case
db -c "UPDATE shifts SET device_code='POS-119' WHERE id='$shift'; $(close_sql 100)" >/dev/null
check 'other terminal does not receive POS118 snapshot' "$(db -c "SELECT NOT (metadata?'pos118_expense_close_v1') FROM shifts WHERE id='$shift'")" t
check 'other terminal financial write unaffected' "$(try_tx other_device "INSERT INTO public.orders(id,tenant_id,branch_id,shift_id,status,order_type,grand_total,total_amount,paid_total,created_at) VALUES ('$order','$tenant','$branch','$shift','queued','takeaway',200,200,0,'$before');")" accepted
# The rollback must refuse after activation: no paid receipt or expense loss.
new_case
db -c "SET ROLE service_role; SELECT public.pos118_shift_expenses_v1('$ss','$shift','add','$expense','ice',1,25);" >/dev/null
if db -f "$root/docs/sql/drafts/pos118_shift_features_pre_activation_rollback.sql" >"$tmp/rollback_active.log" 2>&1; then res=accepted; else res=rejected; fi
check 'rollback refuses after actual expense data exists' "$res/$(db -c "SELECT count(*) FROM public.pos118_shift_expenses WHERE id='$expense'")" rejected/1
printf 'POS118_COMBINED_SECURITY_GATE failures=%s\n' "$failures"
[[ "$failures" -eq 0 ]]
