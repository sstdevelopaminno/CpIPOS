# Stable package change control — Production #637 (2026-12-02 ICT)

## Recovery checkpoint
- Production commit: `32a4361f1d9e178b99a4f8cfa9267dbadc873c64`, PR #637, CI #4235 successful.
- Reference branch: `checkpoint/production-637-20261202`. Never push or force-update this branch. The full SHA, not the mutable branch name, is authoritative.
- Production: `pos.cuttingpointinnovation.com`, Vercel deployment `dpl_Awvb7tjGt8KioWQ4ie2V8R1QN7CY`.
- Owner reports physical UAT passed for #637. This is not evidence of every mode, tenant, Android runtime or CUSTOM physical printer passing. Preserve their existing code while obtaining separate UAT before making claims.
- No database write, schema change, native binary change, package entitlement change, or Vercel deployment is needed to install this source guard.

## Protected groups
The four `stable-baseline-*.json` manifests pin Git blob IDs of 50 selected hot-path files, originally fetched at #637:
- Core: STARTER / GROWTH / BUSINESS — current entitled home/counter, dine-in, buffet, delivery and general sale modes; payment, modal, receipt/reprint, QR, Windows device and renderer. Do not enable modes outside existing entitlements.
- CUSTOM: selected Recycling, Optical and RetailWholesale UI, authorization and print paths. No implicit migration to core paths. Additional specialist files are not exhaustively fingerprinted.
- Shared: order, payment, product profile, feature gates, kitchen, QR, printer routing and job execution. A shared change is cross-package work, even if the bug appears in one shop.
- Policy: profile/mode selection, feature entitlement, performance instrumentation, existing CI and disabled Vercel git deployment.

CI already executes `node --test scripts/tests/*.test.mjs`. The new `stable-package-baseline.test.mjs` fails when any pinned working-tree file is changed or removed without a matching reviewed fingerprint update. Run it directly with `node --test scripts/tests/stable-package-baseline.test.mjs`. It does not freeze or disable customer functionality. It is a regression gate, not a GitHub branch-protection/ruleset or a security boundary; an administrator must enforce required CI and review restrictions separately.

## Change protocol
1. Fetch main and confirm live production SHA. Develop on a separate branch based on current main; never edit the checkpoint.
2. Identify affected package, mode, platform and shared files. Obtain explicit owner scope for any protected changes; prefer isolated extensions and server-authorized package capability flags.
3. Preserve tenant/branch/session/device scoping, authoritative totals, idempotency and print attempt ACK ledger. Never replay a failed/unknown spool automatically. Never add a preview build, idle poll acceleration, background production load or extra production migration.
4. If protected files genuinely need changing, record the precise approved scope, reason, test evidence, UAT and rollback plan in the PR. Review changes and update **only affected** manifest blob IDs in the same PR; do not refresh every manifest simply to silence failures. Keep original baseline SHA as provenance; document subsequent approved revisions and their SHAs. Required CI, Codex review and independent relevant UAT remain mandatory. The gate detects drift but cannot establish owner approval by itself.
5. Require typecheck, lint, full tests, schema drift, migration audit, stable baseline gate and build. For shared files run Core + CUSTOM + Android regression suites and applicable hardware UAT. Merge main only after final CI success; deploy production only if runtime changed, after checking no existing deployment for the exact merge SHA. Documentation/CI-only changes need no Vercel build.
6. If an actual regression appears, stop rollout, inspect exact errors/telemetry, and evaluate the known-good deployment. Never automatically roll back transactions or change production DB records.

## Stability and performance verification
Targets are acceptance criteria, not measured guarantees: interaction feedback p95 <=100 ms; print job claim p95 <=500 ms for active station; start of paper <=2 s after confirmed transaction where hardware/network supports it. Record p50/p95/p99 with sample size, error/timeout rate, queue depth/age and long UI tasks. Separate click-to-commit, commit-to-enqueue, enqueue-to-claim, claim-to-spool ACK and physical paper start. Never equate ACK with actual paper. Compare identical device and workload; do not make a 100% uptime claim from a short window.
- Core matrix: each entitled sales mode, cash/transfer, VAT, stock, member, delivery, held/cancelled bills, kitchen new/delta/cancel, QR auto and manual review, multiple submissions, popup lifecycle, receipt 58/80 mm, reprint PIN, payment notice, QR, opening/closing shift, summary, cash drawer.
- CUSTOM matrix: Recycling purchase/sale and barcode/receipt/report, Optical work order/deposit/balance, RetailWholesale unit/credit and receipts, plus each other existing entitlement. Verify specialist workflows independently, never infer success from Core.
- Native matrix: Windows exact device/driver, Android physical printing and network routing, Web fallback; reconnect, slow network, unknown spool, duplicate prevention. Run controlled test tenants and soak/load outside live sales; preserve idle poll cadence.
- At #637 audit: exact production deployment READY; homepage HTTP 200 and unauthenticated product-profile API HTTP 401. No error/fatal groups in the observed 30-minute deployment log window. POS001 scoped sample: 8/9 jobs ACK, zero pending, one opening-shift failure `windows_spool_failed_or_unknown / Failed to fetch`. Receipt ACK 3.693 s (n=1); kitchen median 3.057 s (n=3); QR 2.010 s (n=1); close shift 2.059 s (n=1). Small route-perf sample: tables median 278 ms (n=3), bill 178.5 ms (n=2), open-bill 436 ms (n=1). Not enough to establish global p95/p99 or UI freeze rate. Investigate the opening-shift bridge connectivity only with reproducible evidence; do not replay it or change already-approved geometry.
