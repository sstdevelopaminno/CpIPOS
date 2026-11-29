# CUSTOM RW — staged atomic transfer execution
Base d0cde4eba0af82b0d2b1217e78003f8dd347ba0a. No UI files changed.

## UI contract (candidate, not live)
POST /api/backoffice/rw-live-transfer-execution
Same origin JSON, authenticated current POS session. Existing draft endpoint remains unchanged.
- {"action":"approve","transferId":"<uuid>","requestId":"<uuid>"} owner, independent from preparer.
- {"action":"dispatch","transferId":"<uuid>","requestId":"<uuid>"} owner.
- {"action":"receive_line","transferId":"<uuid>","requestId":"<uuid>","sku":"A","quantity":1} owner or manager.
Generate one request ID per intentional operation; reuse it with identical payload for retries. Never send tenant, branch, actor, costs, or approval IDs. Read back current transfer state from existing GET draft endpoint after success or uncertain outcome. Existing GET executionEnabled remains false until installed/reviewed; do not show enabled buttons based on this document. 403 denied, 409 business conflict, 422 invalid request, 503 disabled/unavailable. No finance posting.

## Database gates
Production read-only inspection: public.stock_movement_type has purchase, sale_deduction, manual_adjustment, waste, sale_void_restore. Existing PIN trigger applies to manual_adjustment; no change. Existing stock_movements has table INSERT/UPDATE/DELETE grants for service_role and authenticated, with branch RLS for authenticated. Candidate guard requires service_role on RW inserts, verifies command/ledger/transfer linkage, prohibits UPDATE/DELETE on RW rows (including cascades; tenant deletion/archival lifecycle must be reviewed before installation). Legacy movement types unchanged. Fixture now rehearses five original enum labels, separate committed enum expansion, real service role grants, and immutable receipt checks. No live schema change.

## Release gates, in order
1. Full consumer audit (repository code search returned no matches; not proof of absence). Search native, web, reports/exports, generated types, integrations and SQL view/function dependencies. Check display/filter handling and aggregation for new receipt label.
2. Exact PR CI including disposable PostgreSQL, tests, lint, build; no production test transactions.
3. Review tenant deletion/cascade behavior and branch valuation, accounting/AP/GL requirements; no claim of complete finance reconciliation. Review actual constraints, grants, indexes and advisors before deploying.
4. Review/install additive standalone enum migration with its own committed transaction; verify enum and old consumers before execution migration. Install guard/RPC only after compatibility signoff and explicit migration review. Record actual migration versions in repo.
5. Production web deploy only after exact Main CI and verified target; retain default-off RW flags. Require RW_LIVE_READINESS_ENABLED, RW_LIVE_TRANSFER_DRAFT_ENABLED, RW_LIVE_TRANSFER_EXECUTION_ENABLED and explicit approved per-branch stage/flags. No enrollment until agreed controlled branch, verified opening balances and actual hardware/authenticated UAT. No new Supabase project. No existing customer transactions or synthetic live data.
6. Rollback: disable execution flag first; do not remove enum label or delete financial/stock history; use reviewed corrective migrations and reconciliation.

## State
Candidate only. Production CpiPOS-001 remains unchanged. No activation, finance posting or physical UAT performed.

## Production preflight follow-up (2026-11-29)
CI #3974 on 35968915: disposable PostgreSQL passed; typecheck and lint passed when inspected, application verification still running. This evidence is not inherited by subsequent commits.
Executed scripts/sql/rw-transfer-release-preflight.sql on CpiPOS-001 read-only: five expected labels, legacy PIN trigger enabled, zero enrolments/transfers/ledger rows, 18 SQL consumer routines. No movement-dependent SQL views found in the public/app inspection. Existing unique partial index idx_stock_movements_tenant_branch_request_id already covers request ID uniqueness; review need for the redundant candidate index.
**Confirmed lifecycle conflict:** app.claim_due_sales_retention_batch selects ALL movement types older than the package cutoff; app.purge_sales_retention_batch deletes claimed stock movement rows. The new immutable RW receipt trigger would abort that entire purge once an RW receipt enters a batch. app.purge_tenant_business_data directly includes stock_movements; public.it_delete_tenant_cascade deletes the tenant (stock movement FKs cascade). No disabling the guard, no silent data deletion, no changing retention duration without a reviewed policy.
Proposed resolution (not installed): classify RW receipt as warehouse history, keep it out of generic sales-retention claim/purge, design independent RW archival/retention with exact-value ledger/stock traceability and an explicit authorized tenant offboarding workflow; verify compatibility with contractual retention and existing delete/reset behavior. Test ordinary sales archive/purge, mixed sales/RW records, retries, tenant offboarding, and recovery on disposable PostgreSQL. No live customer data used.
Repository scan now runs from the tracked CI checkout (scripts/audit-rw-stock-movement-consumers.sh). It emits file/line/keyword inventory only, not full source or secrets; classify every relevant hit including reports, native clients, generated types and archival consumers. A successful scan is not compatibility signoff.
Security advisor inspection: RW-related INFO rls_enabled_no_policy (server-only tables); no new DDL installed. Release stays blocked until lifecycle, repository audit, exact final CI, branch valuation/finance and authenticated device evidence are reviewed.
