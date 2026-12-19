# Controlled retail/wholesale bulk count (+100)
Standalone opt-in web page: `/preview/pos/stock/bulk-count`. No existing runtime route, native APK, price or stock schema change. This is a one-time count correction, not a goods receipt or test-stock bypass.

Disabled unless all server-side environment values are explicitly configured:
- RW_BULK_STOCK_ENABLED=true
- RW_BULK_STOCK_TENANT_ID and RW_BULK_STOCK_BRANCH_ID: exact, verified target IDs
- RW_BULK_STOCK_RUN_ID: unique UUID for this approved operation; never rotate/reuse to retry
- RW_BULK_STOCK_EXPECTED_COUNT: approved active catalog count, max 2000
- RW_BULK_STOCK_CATALOG_HASH: SHA-256 hex of lowercase sorted product IDs joined with commas
- RW_BULK_STOCK_PLAN_SECRET: separate cryptographically random secret, at least 32 characters, server only
Existing production, release, strict RW mode, stock management, session and owner/manager gates also apply. Configure only after independent review and explicit rollout approval.

Preview must match the exact approved catalog, and all remaining products must have verified carrying costs, mapping and balances. The page lists blockers and does not begin a partial operation. Do not infer or create costs; use verified accounting/receiving records. Owner/manager must confirm actual count evidence before submitting. Scope is bound to signed, expiring product proofs; only +100 is accepted, no client-supplied costs or actors. Each batch contains up to eight sequential calls to the existing canonical RPC, preserving atomic per-item authorization, movement and ledger. There is no new migration and no raw inventory write. A timeout or rejection stops the batch. Reopen preview to reconcile against the retained ledger; never use a new run ID to retry. A new actor can resume uncommitted products after re-preview but cannot replay a prior actor's completed adjustment. Job scope is fixed at approval: additions/archives require reconciliation and explicit reapproval, not silent hash replacement.

Before production: run CI, review scope, test wrong tenant/branch/role, disabled state, zero-cost blocker, altered proof, stale catalog, timeout/retry, exact-once ledger and concurrent sale in non-production; check bounded load. Confirm actual stock count, valuation impact and full approved catalog, then deploy via standard production change control; do not deploy Preview or enable in another tenant. After execution, verify command ledger/movements for the same run and all approved IDs plus +100 per item, disable the feature and preserve audit evidence. Do not overwrite balances or roll back unrelated transactions. If a batch stops, reconcile before resume; no automatic compensating stock mutation.
