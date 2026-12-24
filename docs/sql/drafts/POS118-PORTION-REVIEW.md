# POS-118 portion pricing draft — not deployed

Base: b545ee07cbbc68727e5053328edd0aa55dc2599f (Production). No database modification.
The shop's QR currently submits only selected ingredient IDs; quantity is bowls.
The SQL draft is an internal snapshot builder for the eight existing noodle products only.
It is deliberately outside the automatic migration directory and has no public RPC;
it must not be applied to live as-is. The configured first portion is included,
additional portions use exact existing modifier options and their stock deltas.
Disposable test command:
`psql -X -v ON_ERROR_STOP=1 -f docs/sql/drafts/pos118_qr_portion_pricing.test.sql`.

Remaining release blockers:
- Integrate authoritative snapshot into the scoped QR submission transaction before kitchen ticket and print-job creation. Verify full tax/discount calculation, stock consumption/cancellation/settlement, client request fingerprint, retry and mixed-basket behavior.
- Supply the corresponding catalog prices and per-bowl portion selector (not bowl count) through a server-verified capability only once the transaction path is ready.
- Review protected sales module change; do not change baseline fingerprint until relevant cross-package, native and physical UAT. No Preview.
- Confirm actual cold/warm Kitchen→Sales timings and physical orientation bridge. No change to print queue claim, retry, driver or physical spool; verify physical start and end-to-end printing separately. Read-only sampled previous queue: kitchen p50 claim ~16 s and ACK ~9 s; receipt p50 claim ~0.4 s and ACK ~9 s. Targets not demonstrated.
- The draft returns saved-table navigation to table browser only when no offline order/payment is pending and any stored active order is a queued order for that same table. Table-specific drafts remain stored. Other cases retain recovery behavior.

## Transaction rehearsal
The dedicated app transaction is derived from the verified live QR function with
exact tenant/branch validation, quote validation, native-line identity, request
idempotency, append-only kitchen delta event keys, stock-ledger reconciliation
and tax recomputation. It is not exposed to any public caller. It intentionally
refuses legacy open bills, pending-payment sessions and unsupported modifiers.
The disposable transaction test uses the existing catalog-price trigger and
ingredient requirement function, and a fixture kitchen outbox. It does not
simulate every live trigger, payment path, manual staff review, native UI or
physical printer. No Production activation until those integration gates pass
and the QR picker/API send the validated per-bowl quantity contract.


## 25 Dec continuation — candidate, NOT release-ready
Base: main ecaa6dd60cecb56cc2f3be371c8a6ef8031f3df3 (#857), tree
7f9368d8153fcf674e26b7032ff4e4e0a671c464. Owner explicitly approved
only POS-118 after all release conditions pass. No Preview, live migration,
environment flag change, deployment, or customer bill mutation performed.

- Customer picker has per-ingredient steppers and separately tracked bowls.
  The first portion is included and extra quantities use native configured
  modifier prices. Distinct ordered portions form distinct cart lines and
  request fingerprints. Server validates scope, quote, and selected IDs;
  the customer cannot set the charged price. QR order still waits for staff
  review; the SQL acceptance RPC requires a claimed existing review.
- Cashier payment-method presentation must commit in the same transaction as
  the existing table payment lock, rather than a race-prone second write. The
  public read validates the current session, order revision, payable total
  and absence of unresolved food review/payment. The customer may never
  mark a bill paid. INET provider intent display is not enabled by this
  manual PromptPay path.
- SQL candidates are deliberately outside migrations and only run in the
  disposable PostgreSQL CI fixture. POS118_QR_PORTIONS_RELEASE_ENABLED is
  off by default; do not set it until RPC contract, migration and review
  regressions are verified. Keep existing Production #857 unchanged.
- Remaining blockers: disposable SQL CI and current live schema comparison,
  audit of native settlement/cancellation, retry-after-review-commit, mixed
  legacy/native open bill cutover, kitchen print dedupe and physical POS-118
  UAT. Two stable/print-critical fingerprint checks intentionally remain
  unchanged pending scoped release review; do not bypass them.
- Rollback: before release disable the portion capability, retain all paid
  records and pending submissions, and restore only the known-good web
  deployment if necessary. Never delete records, replay physical print
  jobs, or retroactively change totals.

Read-only Primary check, 25 Dec: active QR source transaction MD5 still matches
8797da88a8db8dd7b1d239d270ff0daf. The payment lock exists with expected signature.
At observation time POS-118 branch had 0 open sessions, 0 pending payments,
0 legacy bills; recheck immediately before any authorized cutover. Existing
configuration has 8 products/56 included options and 1,288 extras; prices are
configured, not hardcoded. The catalog now batches at most four groups to
avoid the REST 1,000-row cap. One active configured PromptPay link, no
uploaded static QR. No actual phone number or customer record was extracted.
Disposable PostgreSQL workflow 51660634862 / job 159688717499 PASS.


### Further isolated candidate (not released)
- Move the portion-only staff review lock, accepted item subset validation,
  actor, committed order and terminal review update into the same SQL transaction.
  Generic review claim/reset is untouched. Added fixture assertions that failed
  stock leaves the review pending, a successful acceptance records actor/order/
  submission atomically, and an identical replay returns the original order.
- Native QR baskets (including plain-only) must submit the priced contract;
  existing legacy-only bills stay on the old path, mixed or unknown snapshots
  fail closed. The POST repeats the bill check. A cashier racing the first
  QR order can still create a legacy bill between read and acceptance; the
  SQL transaction refuses that case without stock/print changes. Do not enable
  until the race and native settlement/cancellation/print paths have been
  verified and there is a controlled cutover. Nothing here changes production.


### Read-only cancellation review (blocking release)
The live app.void_order_and_restore_stock_tx definition MD5
83b8d20979046817941f4d0555fbaa2e totals negative sale deductions without
subtracting prior sale_void_restore movements. With 3 portions deducted and
1 restored by a line edit, a later whole-bill void would restore 3 (stock 101
from initial 100) rather than 2. The live payment routine MD5
97d294cd48f4fd3c8038a9542f34619e already skips a second Table QR recipe
deduction if a sale deduction exists, but full payment/void lifecycle testing
remains required. New draft candidate preserves original routine and changes
only the net calculation for exact POS118 + server-owned portion order marker;
the baseline definition is preserved for a disposable reproduction and strict
hash guard. No change to the live function or stock data. Verify all public
void/manager approval entry points, ACLs, payment and print paths before
requesting release; never relax existing CI fingerprints to activate.
