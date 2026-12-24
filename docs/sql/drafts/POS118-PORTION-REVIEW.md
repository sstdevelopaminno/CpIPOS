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
