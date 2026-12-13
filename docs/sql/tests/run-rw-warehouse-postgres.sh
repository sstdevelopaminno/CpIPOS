#!/usr/bin/env bash
set -euo pipefail
test "${PGHOST:-}" = "127.0.0.1"
test "${PGDATABASE:-}" = "rw_warehouse_test"
bash scripts/audit-rw-stock-movement-consumers.sh
PSQL=(psql -X -v ON_ERROR_STOP=1)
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
# Capture catalog and data fingerprints immediately before and after the
# transactional AP installation/rehearsal. The runner is local/disposable only.
ap_rollback_fingerprint() {
  "${PSQL[@]}" -Atq <<'AP_ROLLBACK_SQL'
select jsonb_build_array('relation',n.nspname,c.relname,c.relkind,c.relrowsecurity,c.relforcerowsecurity,c.relacl,c.relowner)::text
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','app','rw_ap_test_private')
order by n.nspname,c.relname;
select jsonb_build_array('constraint',n.nspname,c.relname,k.conname,k.convalidated,pg_get_constraintdef(k.oid,true))::text
from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','app','rw_ap_test_private')
order by n.nspname,c.relname,k.conname;
select jsonb_build_array('trigger',n.nspname,c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid,true))::text
from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','app','rw_ap_test_private') and not t.tgisinternal
order by n.nspname,c.relname,t.tgname;
select jsonb_build_array('routine',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid),p.proacl,p.proowner,pg_get_functiondef(p.oid))::text
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname in ('public','app','rw_ap_test_private') and p.prokind in ('f','p')
order by n.nspname,p.proname,pg_get_function_identity_arguments(p.oid);
select jsonb_build_array('schema',nspname,nspacl,nspowner)::text
from pg_namespace where nspname in ('public','app','rw_ap_test_private') order by nspname;
-- Hash the complete synthetic AP and ledger rows, not just their counts.
select format('select jsonb_build_array(%L,count(*),md5(coalesce(string_agg(to_jsonb(x)::text,E''\\n'' order by to_jsonb(x)::text),'''')))::text from public.%I x;', name,name)
from unnest(array['finance_accounting_documents','finance_accounting_journals','finance_accounting_journal_lines','rw_supplier_invoices','rw_input_vat_evidence_candidate','rw_ap_gl_mapping','rw_ap_finance_review','rw_ap_gl_links']) name
order by name
\gexec
AP_ROLLBACK_SQL
}
ap_before="$(ap_rollback_fingerprint)"
"${PSQL[@]}" -f docs/sql/tests/rw-supplier-invoice-ap-assertions.sql
ap_after="$(ap_rollback_fingerprint)"
if [[ "$ap_before" != "$ap_after" ]]; then
  echo 'AP_ROLLBACK_FINGERPRINT_MISMATCH: catalog or synthetic ledger data changed' >&2
  exit 1
fi
echo 'RW_AP_TRANSACTIONAL_INSTALL_ROLLBACK_FINGERPRINT_PASS'
unset ap_before ap_after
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
