# Retail / Wholesale unified integration release gate — 2026-12-05 ICT

Status: **development candidate / release blocked**. This is a test and review contract, not approval to merge, apply migrations, enable checkout, or deploy. Production remains Primary-only. Do not alter stable package fingerprints or use a Vercel preview to bypass release controls.

## Executable regression

Run the existing `docs/sql/tests/run-rw-warehouse-postgres.sh` only against its disposable local PostgreSQL fixture. The native tier assertion now includes `rw-procurement-native-integration-setup.sql` in its rollback savepoint. It uses the actual candidate PR/PO, receipt, AP posting, transfer and native cash writer functions. No manual increment to sale stock is permitted in this scenario.

| Checkpoint | Expected |
|---|---|
| Starting branch stock after baseline cash test | 12 pieces, THB 2/unit |
| Approved purchase and warehouse receipt | 48 pieces, 48,000 satang |
| Matched bill and unposted payment proposal | AP 48,000; proposed 24,000; no reduction before posting |
| Reviewed partial settlement | AP 24,000 satang |
| Dispatch and partial receipt | 24 pieces / 24,000 satang still in transit |
| Final receipt and weighted cost | 60 pieces at THB 8.40 (round to 4 decimals) |
| Warehouse / GRNI / transit clearing | zero on scenario-specific mapped accounts |
| Native tier cash sale | 48 pieces; 98,400 satang paid; 1,600 change |
| Cost snapshot and original gross profit | 40,320 and 58,080 satang |
| Closing stock | 12 pieces; no duplicate stock movements/payment on replay |
| Native report including baseline cash sale | two original receipts; 101,550 revenue; 41,520 COGS; 60,030 original gross profit |
| Unauthorized browser execute | denied |

Transfer approval evidence is a synthetic token, not a physical PIN authorization. This scenario uses no-VAT cash checkout and a no-VAT supplier bill. Separate existing suites cover promotion, credit/AR, VAT, refunds, AP input VAT, stock counts, authorization and document flows. Do not describe these separate rollback suites as one complete production system test. The native originals report is not refund-adjusted, does not certify the live GL, and must never be summed into an all-channel total with credit sales.

## Dashboard and accounting reconciliation

- Native originals and credit fulfillment remain distinct sources; each reports scope, date range and unavailable state. An invalid source is not zero. Suppress affected original cash metrics on any mismatch.
- Current AR/AP aging and tenant warehouse totals are not historical snapshots at the sales filter end date. Calls are separate snapshots and tenant-wide inventory must not be added for each branch.
- Production integration requires canonical identity linkage, refund and credit-note recognition, stock valuation/rounding reconciliation, verified payment evidence, and exact chart/period mapping. Reconcile opening balances, purchases, transfers, sales/COGS, returns, closing stock, AR/AP and journals in one repeatable UAT dataset before certifying combined totals.

## Release acceptance (all mandatory)

1. Exact final HEAD: all five workflows successful, no canceled/queued/stale run accepted. Obtain logs for the new cross-module scenario, previous domain regression, auth and stable-baseline checks.
2. Resolve applicable review comments from both the inherited fiscal PR #670 and current PR #671; reconcile branch dependency before merging. Do not merge a stacked PR independently over the same work.
3. Review migration provenance against actual Primary schema/history; generate real migrations using the supported CLI; rehearse against isolated production-like schema with backup/restore proof. Candidate SQL in docs is not a migration.
4. Validate actual role and tenant/branch lifecycle isolation (owner, manager, cashier, accountant, other tenant), permission changes, timeout/replay, race between checkout and stock receipt, and approved/denied accounting periods.
5. Complete canonical sales and credit fulfillment/refund attribution, cash/transfer evidence, tax invoice and credit note issuance, input/output VAT, all GL postings and financial reconciliation. Verify independent finance approvals, stock conservation and idempotent rollback.
6. Verify physical browser/PWA, Android, Windows and mobile parity, printing and reprint (58/80 mm, A4/A5 as entitled), barcode scanning, offline/reconnect, Thai text, and unaffected package modes.
7. Obtain owner/finance release sign-off, branch release scope, backup checkpoint and rollback instructions. Keep checkout and fiscal release fences closed until explicit approval. No Production DB writes or Vercel deployment from this rehearsal.

## Observed preflight

At the 2026-12-05 check, main was `a73d463e2d84b548fbd0a2041401c595135d38bd`. The metadata-only Primary audit found no public `rw_checkout_cash_v1`, `rw_executive_sales_candidate`, `rw_native_cash_originals_candidate`, `rw_credit_fulfill_candidate`, `rw_ap_outstanding_candidate` or `rw_warehouse_dashboard_candidate` functions. These names are candidates, not active capabilities. Reverify current state before release. PR #670 review threads remained unresolved; PR #671 was draft. No live write is needed for this checkpoint.
