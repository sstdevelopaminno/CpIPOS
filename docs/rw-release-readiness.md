# CUSTOM RW release gate — 2026-11-29

Target: CpIPOS PR #586, existing main POS UI and payment flow preserved. RW remains a reusable CUSTOM entitlement per tenant, not a store-specific customization.

## Verified baseline
- CpiPOS-001 and CpiPOS-Communications are the only visible Supabase projects. Only main branch returned for CpiPOS-001. No dedicated RW UAT project confirmed. Communications is NOT an acceptable UAT data plane.
- Prior head 974fc8da5313de279fee8d77f4e49892b8642107 passed disposable PostgreSQL. Main comparison at inspection: 41 ahead, 9 behind, no overlapping changed file paths. Sync/retest against current main before review; do not infer conflict-free content from stale checks.
- Live schema check is read-only: use scripts/sql/rw-release-schema-preflight.sql and existing migration audit. A schema MATCH does not certify the deployment. No RW tables found in Production before this commit. No migration applied.

## Required release evidence (all must pass; no automatic production release)
| Gate | Required evidence |
|---|---|
| CI | Exact merged candidate SHA; typecheck, lint, unit, synthetic PG, build and migration audit |
| Isolated data plane | Explicit approved non-production Supabase project, synthetic tenants and separate roles; never point preview service role to production or communications |
| Migration | Replay actual existing migration chain in isolated environment; resolve drift; security advisors, verified RLS/grants, reviewed additive migration and rollback/restore procedure |
| Checkout | Preserve canonical screen, barcode, held bills, member, discount, drawer, tender, receipts; verify server authoritative pricing/version, one stock deduction, session/device/shift and price policy for all modes |
| CRM / AR | Persist verified scoped customer identity and credit terms; shared credit concurrency, settlement and refunds; no invented cash payment for credit |
| VAT / printing | Verified VAT status and evidence, legal invoice/credit note and receipt numbering, print 58/80 and A4/A5, no unsupported tax recognition |
| Inventory / GL | Exact integer valuation, cost snapshots, returns, period locking, chart mapping, posted AR/AP aging and independent reconciliation |
| Authenticated UAT | At least two synthetic tenants and branches, negative cross-tenant/role cases, actual authenticated web/browser flow, existing Android/Windows/CRM/Recycling/Optical regression |
| Release | Reviewed exact head, approved migration sequence, production deploy SHA and smoke checks; keep flags disabled until all evidence exists |

Current candidate is intentionally cash-only in disposable PostgreSQL, not a Production API. Do not deploy this draft or run the fixture on a live database. No test customer or payment is a real transaction.

## Isolated UAT environment
Only the two live Supabase projects and main branch are visible. Reject both live refs in the shared UAT policy, even when explicitly configured. No cloud resources or secrets changed. A separate approved project or branch must use schema-only migrations, synthetic tenants and users, isolated preview-only credentials, and disabled live mail, payments and printer integrations. Keep feature switches off until schema replay and access checks pass. Never reuse the live communications plane. Disposable PostgreSQL CI does not substitute for authenticated UAT. Main 63c1d45f186b38aaf48cda6e893924eb9257e195 is included as a second merge parent using its disjoint changed file blobs; retest the merged candidate before release.

## Superseding environment decision — shared CpiPOS-001 only
User explicitly rejected a new paid Supabase project or branch. Keep isolated disposable PostgreSQL CI and keep all existing preview/test write fences unchanged. Do not repurpose the fixture for live data. New additive candidate docs/sql/rw-live-branch-release-candidate.sql creates a dormant branch release registry and a service-only readiness RPC, reusing the verified CUSTOM RW THB and owner/manager entitlement predicate. No tenant enrolment rows, grants to browser roles, service-role writes, changes to existing RPCs or write-enabled stage. CI tests default disabled, cross-branch rejection, read-only enrolled stage, contract revocation and grants. Schema columns verified read-only against CpiPOS-001. Not a deployed migration; after CI and actual migration generation/review, install only additive DDL, check grants and zero enrolments, then implement authenticated read-only readiness integration. Real warehouse/checkout/finance writes require separate verified migrations and canonical contract review; no synthetic transactions against existing customer data. Physical hardware tests require a controlled test tenant and actual devices. No new cloud resources.

## Installed dormant production foundation
Applied exact CI-tested additive SQL via Supabase migration rw_live_branch_release_v1, actual migration version 20261129072924; repository records the server-assigned version and identical SQL. Post-install read-only verification: RLS enabled; zero release rows; anon/authenticated no read or RPC EXECUTE; service_role SELECT only on registry, no INSERT/UPDATE/DELETE/TRUNCATE; both RPCs SECURITY INVOKER. Actual eligible owner context tested read-only, 1 context; eligible=true and readiness_enrolled=false, every write/release flag false. Security advisor reports INFO RLS enabled/no policy for service-only registry by design (no browser grant). Added GET /api/backoffice/rw-live-readiness, session-derived scope and stock feature/role checks, exact production URL and explicit RW_LIVE_READINESS_ENABLED=true switch (not configured); no POST or activation. Never relax existing UAT fences. No enrolment row, no sales/stock/GL migration, no production web deployment or hardware test. Next: CI exact SHA, controlled read-only endpoint release, verified administrative enrolment and separate production warehouse/checkout migrations. No new Supabase resources.
