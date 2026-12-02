# PR #647 — Customer Display controlled release / physical UAT record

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
