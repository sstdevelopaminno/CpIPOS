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
