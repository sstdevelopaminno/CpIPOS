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
