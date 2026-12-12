#!/usr/bin/env bash
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGDATABASE:-}" = "rw_warehouse_test"
bash scripts/audit-rw-stock-movement-consumers.sh
PSQL=(psql -X -v ON_ERROR_STOP=1)
# Client endpoint is loopback, but Docker PostgreSQL sees its own container IP.
# Mark only the named synthetic database after checking the client target.
"${PSQL[@]}" -c "comment on database rw_warehouse_test is 'rw-opening-gl-disposable-v1'"
"${PSQL[@]}" -f docs/sql/tests/rw-warehouse-fixture.sql
"${PSQL[@]}" -f docs/sql/rw-transaction-lock-candidate.sql
bash docs/sql/tests/run-rw-transaction-lock-concurrency.sh
"${PSQL[@]}" -f docs/sql/rw-live-branch-release-candidate.sql
"${PSQL[@]}" -f docs/sql/tests/rw-live-branch-release-assertions.sql
"${PSQL[@]}" -f supabase/migrations/20261129073333_rw_warehouse_purchasing_schema_v1.sql
"${PSQL[@]}" -f supabase/migrations/20261129073840_rw_live_warehouse_summary_v1.sql
"${PSQL[@]}" -f docs/sql/rw-live-transfer-enum-candidate.sql
"${PSQL[@]}" -f docs/sql/tests/rw-live-master-command-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-retention-lifecycle-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-catalog-save-assertions.sql
bash docs/sql/tests/run-rw-master-batch-concurrency.sh
"${PSQL[@]}" -f docs/sql/tests/rw-live-branch-stock-adjustment-assertions.sql
bash docs/sql/tests/run-rw-quantity-only-concurrency.sh
bash docs/sql/tests/run-rw-archive-concurrency.sh
"${PSQL[@]}" -f docs/sql/tests/rw-live-inventory-write-fence-assertions.sql
"${PSQL[@]}" -c 'drop function public.rw_live_warehouse_summary_v1(uuid,uuid,uuid)'
"${PSQL[@]}" -f docs/sql/tests/rw-live-warehouse-schema-assertions.sql
for file in rw-warehouse-schema rw-branch-adjustment rw-warehouse-inbound rw-warehouse-draft rw-warehouse-transfer-approval rw-warehouse-pin-adapter rw-warehouse-dispatch rw-warehouse-receive rw-warehouse-finance-intents; do
  "${PSQL[@]}" -f "docs/sql/${file}-candidate.sql"
done
"${PSQL[@]}" -f supabase/migrations/20261118164343_finance_accounting_v2_documents_journal.sql
"${PSQL[@]}" -f docs/sql/rw-warehouse-gl-candidate.sql
"${PSQL[@]}" -f docs/sql/tests/rw-warehouse-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-warehouse-gl-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-warehouse-multi-tenant-assertions.sql
"${PSQL[@]}" -f docs/sql/rw-verified-purchase-receipt-candidate.sql
"${PSQL[@]}" -f docs/sql/tests/rw-verified-purchase-receipt-assertions.sql
"${PSQL[@]}" -f docs/sql/rw-procurement-order-candidate.sql
"${PSQL[@]}" -f docs/sql/tests/rw-procurement-order-assertions.sql
"${PSQL[@]}" -f docs/sql/rw-supplier-invoice-ap-candidate.sql
"${PSQL[@]}" -f docs/sql/rw-ap-review-candidate.sql
"${PSQL[@]}" -f docs/sql/rw-ap-finance-posting-candidate.sql
"${PSQL[@]}" -f docs/sql/tests/rw-supplier-invoice-ap-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-advanced-warehouse-assertions.sql
"${PSQL[@]}" -f docs/sql/rw-sales-ar-test-candidate.sql
"${PSQL[@]}" -f docs/sql/tests/rw-sales-ar-assertions.sql
# Separate connections. Simulate the existing POS delta writer holding a row lock.
# Receipt must wait and apply its delta to the updated quantity, not a stale snapshot.
PGAPPNAME=rw_test_sale "${PSQL[@]}" <<'SQL' &
begin;
update public.ingredients set quantity_on_hand=quantity_on_hand-4
 where id='00000000-0000-0000-0000-000000000051';
select pg_sleep(5);
commit;
SQL
sale_pid=$!
trap 'kill "$sale_pid" 2>/dev/null || true' EXIT
ready=0
for attempt in {1..40}; do
  if [[ "$("${PSQL[@]}" -Atc "select count(*) from pg_stat_activity where application_name='rw_test_sale' and wait_event='PgSleep'")" = "1" ]]; then
    ready=1; break
  fi
  sleep 0.1
done
test "$ready" = "1"
PGAPPNAME=rw_test_receipt "${PSQL[@]}" -c "set role service_role; select public.rw_receive_candidate('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000072','00000000-0000-0000-0000-000000000031','00000000-0000-0000-0000-000000000122','A',2)" &
receipt_pid=$!
wait "$sale_pid"
wait "$receipt_pid"
trap - EXIT
"${PSQL[@]}" <<'SQL'
do $$ begin
  if (select quantity_on_hand from public.ingredients where id='00000000-0000-0000-0000-000000000051') <> 13 then
    raise exception 'CONCURRENT_SALE_RECEIPT_LOST_UPDATE';
  end if;
end $$;
select 'CONCURRENT SALE / RECEIPT PASSED';
SQL

# Distinct branch sessions compete for the same tenant-wide credit limit.
bash docs/sql/tests/run-rw-credit-concurrency.sh

# Rehearse captured canonical RPCs and price trigger in a minimal fixture, never production.
"${PSQL[@]}" -f docs/sql/tests/rw-canonical-rpc-fixture.sql
"${PSQL[@]}" -f docs/sql/tests/rw-checkout-cash-rpc-install-assertions.sql
bash docs/sql/tests/run-rw-cash-authorization-concurrency.sh
"${PSQL[@]}" -f docs/sql/rw-canonical-rpc-test-candidate.sql
"${PSQL[@]}" -f docs/sql/rw-canonical-fiscal-payment-invariant-candidate.sql
"${PSQL[@]}" -f docs/sql/tests/rw-canonical-rpc-assertions.sql
bash docs/sql/tests/run-rw-canonical-stock-concurrency.sh
"${PSQL[@]}" -f docs/sql/tests/rw-canonical-fiscal-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-canonical-tender-assertions.sql
# Reuse the existing invoice schema in the disposable fixture only.
"${PSQL[@]}" -f supabase/migrations/20260825072057_pos_tax_invoice_registry_v1.sql
"${PSQL[@]}" -f supabase/migrations/20260825162500_pos_tax_invoice_routed_print_compat.sql
"${PSQL[@]}" -f docs/sql/rw-canonical-document-candidate.sql
"${PSQL[@]}" -f docs/sql/tests/rw-canonical-document-assertions.sql
bash docs/sql/tests/run-rw-canonical-document-concurrency.sh
"${PSQL[@]}" -f docs/sql/tests/rw-checkout-production-readiness-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-checkout-foundation-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-checkout-writer-assertions.sql
"${PSQL[@]}" -f docs/sql/tests/rw-checkout-foundation-install-assertions.sql

# Separate synthetic database; candidate is not applied to any live system.
"${PSQL[@]}" -c 'create database support_dine_in_test'
PGDATABASE=support_dine_in_test "${PSQL[@]}" -f docs/sql/tests/support-dine-in-financial-snapshot-assertions.sql
