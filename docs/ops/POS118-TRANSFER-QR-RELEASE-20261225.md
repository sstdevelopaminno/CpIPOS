# POS-118 isolated cashier transfer QR release candidate
Owner scope 2026-12-25: verify and release to Production, without affecting other
tenants, especially SUPHALAK/RetailWholesale or the standard print path.
This candidate intentionally excludes PR #858 portion pricing, stock, review
and legacy/native basket transaction changes; those require separate end-to-end
verification. Previous Production main ecaa6dd60cecb56cc2f3be371c8a6ef8031f3df3 (#857).

- Backend: authenticated exact POS-118 tenant/branch/device may publish the
  actual cashier cash/transfer choice in the same transaction as the existing
  payment lock. Only one new scoped, service-role-only SQL routine, no changes
  to the existing routine, triggers, orders, payments, stock, or print queues.
  Generic cash/transfer locking in all other branches and packages stays unchanged.
  Zero/partial amounts keep the normal lock without exposing a QR.
- Customer screen: scope route already restricted to POS-118 branch; only a
  matching transfer method, current session/revision, amount and no unresolved
  review/payment expose the configured merchant's QR. No customer paid action.
  The cashier still confirms actual receipt. INET is not substituted by manual QR.
- Cashier changes: only the existing POS-118 device predicate adds the marker
  and serializes optional lock writes. All other devices use the original lock
  arguments and sequence; no shared print worker, job claim, queue, print layout,
  driver, receipt generation or stock/settlement procedure changed.
- Reviewed baseline update: exact source
  `apps/backoffice-web/src/components/pos/pos-sales-module.tsx` only, in core and
  print-critical manifests; 8c627f1348b98d5ae7f3029bf6575777e92f5096 →
  869c2b0202f253dacb60402952f86beb71389d87. No baseline provenance removed,
  no shared QR-order writer changes; preserve all remaining fingerprints.
- PR #858 isolated SQL and 2,457 web cases passed, but this narrower release
  is independently tested on its own SHA; production requires successful CI,
  SQL fixture, cross-package regression, exact SQL ledger reconciliation, and
  no active scoped payment locks during install; physical verification is on
  owner-controlled POS-118 after production READY under print change control.
  Never assert physical speed from CI. No live customer sales used for tests.
- Rollback: previous known-good #857 deployment; retain the dormant additive
  service-only routine and actual customer data. Do not replay printers or
  revert customer transactions. If customer QR mismatch, disable by reverting
  web deployment; no payment/stock automatic mutation.

## Production database installation evidence (2026-12-25 ICT)
- Exact reviewed PR #859 commit `aaa709258457a8122df6d27bd7b63f6e79626c46`,
  tree `5c01c947ccb9ed79d013bf8647898f35a964fc0b`. PR CI 51661854363,
  RW isolated Auth 51661854359, Suphalak PostgreSQL 51661854431 and POS118
  PostgreSQL 51661854383 all SUCCESS; push SQL 51661824162 SUCCESS.
  Local 2,451 web tests, 136 script tests, typecheck and lint (zero errors) passed.
- Preflight: primary main still ecaa6dd60cecb56cc2f3be371c8a6ef8031f3df3 and
  production alias on READY dpl_DrXXstn7cEg7d9TGjUyH9eiVxcJE.
  POS118 active sessions=0, pending payment=0, active other client transactions=0,
  waiting locks=0. New routine absent. Original app/public functions unchanged.
- Exact reviewed SQL installed once via apply_migration; success. Live ledger
  version `20261224203449_pos118_cashier_transfer_qr_lock_20261225` matches
  repository migration file byte-for-byte with reviewed draft (SHA256
  `ecd3611343c367aad6996468c4e811e477177b1c118a20ea27d044136a6ebc55`).
  Ledger 404 → 405, old version/name digest unchanged
  `70397a6711513c76dc977468d93acf24`. No historical repair or replay.
  Original app/public lock function definition MD5 unchanged:
  `f8c2d4cc4990a5a50a813a362ed591a2` /`8de3f97cd1ef2eeaf8e8584fba028867`.
  New wrapper definition MD5 `6f34d81c3f99639b236f62b0d6b6d6d7`;
  owner postgres, service_role execute only, anon/authenticated denied.
  This additive routine is unused by current production runtime.
- Final ledger-only commit requires a fresh CI pass and exact main/production
  verification. Physical customer QR/payment method and device checks remain
  pending until the owner-controlled post-release test.
