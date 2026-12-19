# POS-118 — migration-free phase-1 checkout feedback (2026-12-19 ICT)

Owner requested a narrow release instead of waiting for the integrated restaurant
PR #779. Source checkpoint: main 757c69fcf4af998484c2119a08e53732e2049e65;
live known-good runtime 041d1907e3501858d71c1e0795e1c7f621e76135 (#776).
Keep PR #779 unmerged and its migration, private ingredient settings, price
surcharges, authoritative restaurant writer, separate food-ticket confirmation
ledger, and payment revision gates intact for separately validated release.

## Scope
- Extract Phase 1's immediate order-creation feedback only. Require the existing
  exact HUA tenant/branch 002/device POS-118/native-bridge flag; exclude blocked
  devices, RW, Optical, general-sale profiles, buffet, delivery, offline, empty
  orders and already-open blocking overlays. No feature grant or configuration.
- After existing checkout validation, show item names/quantities while the
  original tax and order request runs. Provisional data contains no prices,
  taxes, total, order ID or payment actions. Keep it provisional until existing
  confirmed/cached review or error/cleanup. Preserve duplicate-submit lock and
  existing offline queue, stock, order, payment and receipt business rules.
- All other checkout paths retain original behavior. No added request, SQL,
  migration, database/role/entitlement change, print job, drawer command, APK,
  Vercel preview, new project, or customer sale. This is earlier visible
  feedback, not a measured database or printer speed improvement.

## Change Control
Two protected files change, both already pinned by Core and print-critical
manifests: pos-sales-module.tsx and pos-payment-modals.tsx. Other runtime
protected files and prior baseline checkpoints must remain unchanged.
Independent source review, relevant automated cross-package/UI/Auth checks and
reviewed precise two-path fingerprint update are mandatory before merge.
No blanket refresh or bypass. CI build and all exact-head checks required.
No production deploy until reviewed merge; use existing Vercel project/domain.
Physical UAT on POS-118 after READY: dine-in and takeaway, item list visible
during wait, no prices or payment action before confirmed review; exact cash,
manual transfer, retry/conflict/offline, portrait/landscape and unchanged receipt,
drawer and cutter. Confirm branch 001 and Core/RW/Optical unaffected by scope.
No simulated results claimed as physical UAT. If regression, disable/rollback
via prior known-good runtime or revert exact scoped patch and manifest changes;
never replay transactions or print jobs.

## Reviewed fingerprint amendment (2026-12-19 ICT)
- Owner approved the smaller migration-free release instead of changing the
  database or recovering another schema-access path. No new functionality
  enabled for any other tenant, branch, device or package.
- Exact reviewed source: `1a3ca5327a7137a38f22fac0dbfaaa36b66f5b28`.
  Independent Codex source review completed without findings or unresolved
  findings ([review receipt](https://github.com/sstdevelopaminno/CpIPOS/pull/783#issuecomment-7860157688));
  review request included scope isolation, Auth/payment boundaries and cleanup.
  No separate Security Review report was generated at this checkpoint.
- Local targeted tests: 8/8 PASS (5 new pending-preview and 3 existing POS-118
  cart/cash/ingredient tests); `git diff --check` PASS. Exact source CI
  [50438290805](https://github.com/sstdevelopaminno/CpIPOS/actions/runs/50438290805)
  Typecheck PASS; all remaining CI/Auth checks must pass on the final head.
- Precise Core and Print Critical fingerprint changes only: `pos-sales-module.tsx`
  `ca19267930419f2fc8014e8a7535ccab8dc5459a` → `fbec2810754e2d85e68e0453ce37d7663a8293e0`;
  `pos-payment-modals.tsx` `d0d44d28e272b1ae6a1fabb7159ad10374ad9946` →
  `11e4d8bf70c5658e7d1870fdc5f024765f0ed5c5`. Leave every other entry,
  baseline commit, production checkpoint, rule and workflow unchanged.
- Final independent review, full CI/Auth and applicable cross-package regression
  remain mandatory. Do not treat this amendment as permission to skip checks.

## Regression assertion refinement
- CI run [50438511898](https://github.com/sstdevelopaminno/CpIPOS/actions/runs/50438511898)
  on `02e8fbd803521bf07a43f1196a8244eb17ba110b` passed Typecheck, Lint and
  synthetic RW PostgreSQL; Vitest reported 2,330 passed and one failed.
  The legacy test expected the tax refresh immediately after `try` and the
  submitting cleanup immediately after `finally`, although both are still
  protected by the original checkout error boundary.
- Update only that existing regression assertion: isolate the checkout handler
  and assert the guarded start, tax refresh, catch and finally occur in order;
  verify offline queue handling remains inside catch and all three cleanup
  operations remain inside finally. Retain all other migration/table/RPC
  assertions. No runtime or fingerprint changes in this amendment.
- Targeted local tests 8/8 and standalone assertion reproduction PASS.
  Exact amended-head full CI/Auth, Code Review and Security Review re-required.
