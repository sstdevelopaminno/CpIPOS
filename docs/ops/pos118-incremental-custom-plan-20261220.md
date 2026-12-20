# POS-118 incremental Custom Restaurant plan (2026-12-20)

Supersedes the proposed combined release of draft #795. That PR remains a reference, not an approved release candidate under this plan. Baseline main: `8dbdc409629b76b111d94d353c94f11451dd37df`.

Scope: HUA Ramkhamhaeng 118 branch 002, POS-118 UUID `03af6b52-18e3-4a55-a480-8d10ba51d354`; existing authenticated Custom package, tenant, branch and active device policies. Do not alter other branches, core business transactions, public APK, cash drawer, credentials, roles, protected approvals, or paid services. No direct schema capture/export required for a source-only increment without schema or transaction changes; keep existing CI/schema-drift checks intact.

## Increment 1 — isolated presentation

- Use the existing `loadHuaOrientationKey` server policy and `HuaOrientationRoot` for a device-exact screen-only visual marker.
- One horizontal menu scroll owner (includes Settings), larger centered and vertically scrollable cart drawer with touch-sized controls. No modified API, DB migration, pricing, payment, kitchen, printing or native behavior. A data attribute adds no permission.
- Test exact scope, refusal for other tenant/branch/device or kitchen role, screen-only styling, existing orientation policy and print agent identity. Local source tests are not actual tablet verification. Require CI, reviews, exact owner merge/deploy authorization, production READY, portrait/landscape customer UI UAT, and non-target regression before claiming completion.
- Roll back via reviewed revert/redeploy if required; no DB or credential rollback.

## Follow-up increments — independent review

2. Catalog imagery: reuse existing authenticated product media API/cache and cart UI, bounded retrieval and fallback; no checkout dependency. Assess native/tablet interaction separately.
3. Ingredient portions: audit existing recipe, modifier, manager permission and server-authoritative price/stock rules. Seven manager-provided rates; never derive price from cost, trust client totals, or use an uncontrolled local setting. If no supported server-authoritative pricing path exists without a shared DDL, hold this increment and explicitly present the gap, not an incorrect or incomplete price feature.
4. Food-order slip: use existing scoped print assignment and canonical order lifecycle, idempotent exact document type and ACK ledger if compatible. Keep paid receipts distinct; no forced routing, new shared trigger, duplicate replay, cash drawer or APK distribution. Do not bypass the kitchen or introduce food-order confirmation if existing server policy cannot support that semantics. Verify actual output and cutter on POS-118, not ACK alone; staged native UAT only after explicit readiness.

Release each reviewed increment independently, not as a bundle with blocked changes. Never claim unimplemented behavior is ready; maintain current customer sale functionality. Do not revive #795 migration or protected export automatically.
