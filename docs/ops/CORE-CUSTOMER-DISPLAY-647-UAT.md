# PR #647 — Customer Display controlled release / physical UAT record

Status: **PRODUCTION READY — OWNER DINE-IN UAT PASS 7/7 — SCOPED SOURCE REGRESSION LOCK PROPOSED — FULL PHYSICAL MATRIX AND SECURITY REVIEW OPEN**.

## 2026-12-02 production acceptance and spec lock

- Runtime SHA: `6ac8e2b1119fb71204c65fc8d472d91ed75e5794`; deployment `dpl_G5VySzPfWYX4LkguduLpz7U2PgNe`, READY, primary domain `pos.cuttingpointinnovation.com`. Recovery reference: `checkpoint/production-647-20261202` (never move/force update); preserve prior #646 separately.
- Owner-reported physical dual-screen dine-in PASS 7/7: select table with items; display items and totals; cash received/change; transfer QR; switch table without stale previous bill; completed sale returns to logo; existing printing unchanged. Evidence: https://github.com/sstdevelopaminno/CpIPOS/pull/647#issuecomment-7348217906 . Device runtime/platform version was not provided; other platform combinations remain unverified.
- Live DB CpiPOS-001 confirmed STARTER and GROWTH grant rows inserted only; BUSINESS true unchanged; CUSTOM no base grant (specific tenant/branch decisions retained); protected grants hash `fb7c49cf1880375a0f3e306f63902e6b`; display override hash `8c07bbbd2a10d50f4b33f74ae6fcd6d2` (3 rows). Growth branch 001 POS001 latest state idle, zero items and no QR, confirmed 21:13 ICT. No intermediate history claimed.
- Regression contract: standard CORE uses selected checkout bill and exact cashier pricing; preserve cart/cash/QR/paid/idle transitions, no stale QR or prior-table amount; server session, tenant, branch, device and entitlement checks remain mandatory. No change to CUSTOM/Recycling/Optical/RetailWholesale routes or grants, shared print rendering/calibration, payments, kitchen or drawer. Keep existing mode limits and explicit feature overrides.
- Source guard: `docs/ops/stable-baseline-customer-display.json` pins additional display implementation, API, catalog and regression tests at exact production SHA, alongside existing core/shared/custom/policy and print gates. Changes require explicit scope, relevant cross-package tests, CI/review and applicable physical UAT; never refresh fingerprints just to pass. Do not remove the guard. No runtime changes or Vercel deploy needed for docs/CI-only lock.
- No full physical certification: P1 remains open until relevant outstanding hardware matrix is reviewed; official Codex Security Review receipt remains absent. Scope is owner-tested dine-in and source drift prevention only. Preserve user-approved live data; no replay of sales or automatic entitlement rollback.

## Historical candidate record (before production release)

Status: **CANDIDATE ONLY — PHYSICAL UAT NOT RUN — P1 OPEN**.
Production reference: #646, `77983184bc93fd83b3ee698dd6aab41f63143fb9`, deployment `dpl_FrRau8TRqFq9mmct3CnePaFxqub8`.
Owner approved standard Customer Display for existing entitled CORE modes. No approval to bypass physical UAT or silently resolve Codex P1.

## Evidence and scope

- Previous candidate `2313a2267871aef0a57eb275ef9fa28de285897a`: CI #4274 success. Codex P1 remains unresolved (discussion_r4767978226).
- Added actual publisher/payment observer event-handler tests with a simulated browser adapter and screen SSR. This is **not** physical hardware UAT or an authenticated end-to-end test of a live API.
- Existing reviewed fingerprints are candidate fingerprints only; no accepted physical baseline is asserted. No changes to gate, checkpoint refs, printer layout, calibration, native binaries, payment API or CUSTOM entitlements.
- Do not deploy preview. Use an authorized local checkout of the exact candidate against isolated test fixtures to satisfy the pre-merge gate, or obtain an explicitly agreed production-only controlled-device acceptance process under PRINT-STANDARD-CHANGE-CONTROL.md. Do not expose unvalidated display grants to all live stores simply to test.
- Migration history drift exists; no bulk migration repair. The approved data-only catalog SQL is separate from source migrations. Run only after the matching release and release gate approval, never change contract mode ceilings or overrides.

## Required physical matrix (all pending; execute only authorized fixtures)

| Package / mode | Windows dual screen | Android dual screen (if supported) | Paired web |
|---|---|---|---|
| STARTER / entitled mode | NOT RUN | NOT RUN | NOT RUN |
| GROWTH / each entitled mode, especially dine-in | NOT RUN | NOT RUN | NOT RUN |
| BUSINESS / each entitled mode (general, takeaway, dine-in, buffet, delivery as licensed) | NOT RUN | NOT RUN | NOT RUN |
| CUSTOM / existing entitled display and printing paths | NOT RUN | NOT RUN | NOT RUN |

For each licensed combination: enter cart, discount/VAT, review bill, cash received/change, QR actual provider/amount, cancel/back, paid only after commit, reset, switch two tables with different totals, switch devices/branches using authorized fixtures, disconnect/reconnect, verify no cross-bill data, stale QR, duplicated payments or prints. Check both actual screens and print receipt/drawer/Kitchen where applicable. Confirm single-screen Android remains suppressed. Do not manufacture live customer sales. Record exact SHA, platform/runtime version, device, package/mode, time, expected/observed, redacted evidence and tester approval. Untested combinations remain unverified.

## Rollback / decision

- Preserve #646 as known prior release. If incorrect total, stale QR, cross-scope data, print regression or blocking UI is observed, stop testing and release; evaluate rollback to verified prior deployment without reverting transactions.
- Before enabling catalog data, capture current feature rows and explicit overrides. Reversal only under authorization, restoring those exact rows, never all package metadata.
- P1 is not closed by this document or CI. Physical evidence must be recorded and reviewed. No accepted Stable Baseline Lock until the release gate is satisfied.
