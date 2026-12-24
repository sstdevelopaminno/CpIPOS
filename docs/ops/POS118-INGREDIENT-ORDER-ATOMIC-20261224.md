# POS-118 ingredient price and atomic dine-in order candidate (24 December 2026)

Scope: Ramkhamhaeng 118 only. Source-only candidate; NOT a production migration and not wired into the sales endpoint. Do not execute against a merchant database. The existing rate-storage candidate is a prerequisite.

## Contract
- First selected noodle portion included; additional portions use each selected ingredient's configured selling-rate, not purchase cost or an arbitrary cashier adjustment. Unconfigured rates are not invented.
- Stock consumption uses the selected noodle type and number of portions times the recipe quantity; existing recipe quantities, non-choice ingredients and unrelated stores are preserved. No historical stock correction.
- A new, dedicated pilot dine-in order is enrolled atomically. Existing legacy bills are not enrolled or silently reinterpreted.
- Each priced line holds an immutable price and stock snapshot; decreasing its quantity preserves its original price, increasing it requires a new line identifier/current quote.
- Server-only RPC validates actor/session, scope, exact claimed amount, revision, idempotency key, stock, table association and one-use line permits. A failed write rolls back all effects. A replay returns the recorded result. The price trigger is retained rather than bypassed.
- Canonical create/replace/stock and kitchen routing routines are incorporated in the source candidate. The test uses a disposable PostgreSQL service, synthetic products and an outbox capture (not real KDS/printing).
- The legacy order-item path is guarded for enrolled orders; never enroll a production bill until payment, void, QR, and other callers have been reviewed and integrated.

## Release gates still open
1. Run isolated atomic PostgreSQL fixture; inspect actual results and fix any failure. Recheck canonical function definitions and migration drift against production before any migration.
2. Wire scoped server API and checkout cart: server-generated quotes; stable line IDs and revisions through cart clone, rehydration, pending submission and retry; route create/edit/clear through atomic contract; disallow legacy fallback for an enrolled bill.
3. Exercise payment, void, table transfer, QR and concurrent cashier/table/device paths. Verify kitchen outbox, real pilot KDS and print, tax and receipt totals; regression-test other tenants including Suphalak.
4. Security/code review and all final CI gates; explicit scoped migration/rollout approval with rollback plan. Keep flags off and the PR draft until gates pass. Do not preset noodle rates or edit actual stock/merchant data in this stage.

## Stage 3 verified (GitHub Actions)
- First atomic suite: commit cb6a5cf57e8d182ba3f21393c4dc39fd7cb94782, run 51517868878: PASS (rates, selected grams, atomic create/append/replay/cancel/clear, immutable snapshot, failed-stock rollback, synthetic kitchen outbox).
- Expanded suite: commit d7fc1909584d971d61f37087fd8378196b86c93d, run 51518315756: PASS (also mixed ordinary product, fixed ingredient, partial cancellation, discount/tax, unrelated merchant canonical checkout). These are disposable PostgreSQL integration tests, not live merchant UAT.
- Suphalak catalog delegation and ingredient rate isolated checks also passed at the expanded commit. Full application CI/Auth results must be verified at the final head.

## Stage 4 wire contract (not yet an HTTP integration)
The pure TypeScript order parser and RPC-argument builder reject spoofed tenant/session/actor, noncanonical request ID, unknown payload keys, duplicate line/ingredient IDs, unsafe money, invalid quantity, unstable retained-line shape, stale displayed tax/total, and unauthorized device/flag combinations. Server-computed tax data is required and prices remain subject to database checks. New and retained lines have distinct wire shapes; clear is only accepted for an existing revision. Local unit tests exercise the exact 150 THB example. The functions deliberately have no production caller yet. No flag or schema change has been applied.

## Product / Production report: stage 5 draft HTTP boundary
At base head 6cfd0a6deb4ce37c54f5f5842f7fac0840c91a20 all five GitHub workflows completed successfully: 51518692497 rate PG, 51518692498 atomic PG, 51518692513 Suphalak PG, 51518692618 RW Auth, 51518692566 application CI.
The new dedicated `/api/pos/ingredient-portions/commit` draft route is guarded by independent quote and atomic release flags, exact POS-118 session, both sales permissions, current authenticated shift, core feature check, device policy and RW fence. It parses a bounded same-origin body, calls a service-role exact-request recovery before mutable tax or queue checks, uses server tax and one atomic RPC, validates the receipt, and never falls back to legacy/direct order writes. The candidate checks active table state inside the transaction, captures an immutable receipt, and can recover an exact prior receipt after table or rate changes. Only a fresh commit calls best-effort print recovery; an ambiguous outcome retries lookup, not the sale. Request identity must be preserved by the client.

Local route simulation (actual route code, synthetic adapters) and policy tests passed 17/17. Expanded isolated PG recovery and disabled-table checks, full CI and independent security review must be verified on the new head. Feature flags stay off; the client cart/checkout/rehydration/retry and clear flow are not wired yet; payment, void, QR, table transfer, real KDS and print compatibility remain open. No production SQL, migration, feature flag, merge, deployment or APK change has occurred. Do not activate any flag before all release gates pass.
