# POS-118 direct food confirmation: review-only

Decision confirmed 2026-12-22: Hua 002 / POS-118 only; the existing receipt
printer is the food-slip printer; manual bank-transfer confirmation by the
cashier after checking actual funds; tender is allowed after confirmation,
without waiting for kitchen-ready.

The existing PRIMARY route was read-only verified: one enabled branch-wide
kitchen assignment, one copy, 80mm Bluetooth bridge receipt profile, registered
runtime POS-118. Device reports needs_check, not online. Do not change printer
settings or manufacture a readiness signal. No production write or print.

This additive candidate introduces a service-only RPC for atomic order/recipe
deduction, its immutable confirmation snapshot and one existing print_jobs
queue record. The queue is independent of kitchen_tickets so canonical
dine-in terminalization does not supersede it. Exact assignment/device/profile
and online status are required. Replay returns the original job ID, not a
new physical attempt. One allowed attempt, escaped Thai HTML, no sales price,
no drawer or other printer fallback. A pending job is not delivery proof.

Still intentionally blocked before release:
- Confirm the physical GLPrinter bridge consumes the job once, renders Thai,
  cuts correctly, reports uncertainty without auto-replay, and preserves it
  after payment. The live device is not yet qualified.
- Explicit cancellation-slip/disposition and recovery for direct confirmed
  bills (including a failed/unknown print). A narrow cancel guard fails closed
  instead of silently losing a food cancellation. Existing unconfirmed or
  zone-based orders retain their prior flow.
- Dedicated gated API and cashier UI, permission/entitlement and read-only
  replay, no legacy fallback; transfer confirmation and whole-shift
  reconciliation; independent code/security review, full exact-head CI and
  full isolated schema rehearsal.
- Review production print_jobs business-ref and QR triggers and exact migration
  history with the full schema, verify existing flow unaffected. Then controlled
  migration only after change-control and operational readiness. No live
  migration, activation, merge or deployment in this increment.

The attached disposable PG17 fixture uses synthetic printer records only.
It asserts missing/unqualified route rollback, foreign-session denial,
snapshot and HTML escaping, exactly one job on replay, settlement while food
print remains pending, and direct cancellation being fenced until safe.
