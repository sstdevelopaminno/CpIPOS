# POS-118 restaurant customer flow — review checkpoint, 2026-12-25 ICT

Production baseline: main f203ee1 (PR #851). Scope: existing restaurant CUSTOM POS-118 tenant/branch; no other store, package, physical printer or payment settlement changes intended. Do not merge or deploy this worktree before protected-path review and relevant UAT.

## Owner-approved live configuration (separate from source)
The eight existing noodle products already have seven linked ingredients each. Before change, QR selection was disabled and max=0 on all eight. Explicitly approved: enable selection and max=1 for precisely those eight active products; no change to prices, recipes, stock movements, other products or tenants. Verified 8/8 enabled in a separate read-only query. Subsequent observed genuine QR order item recorded one selected ingredient with name in existing metadata; kitchen ticket/print job records were present for that bill. The legacy QR selections are a free selection annotation; do not infer POS118 paid-Choice stock-deduction parity from this observation. No migration applied.

## Draft source
- Scoped one-noodle radio picker / mandatory UI selection; existing authoritative max=1 configuration and native price/stock checks remain. Do not claim server min-selection or paid extras support; validate legacy QR stock accounting separately.
- Customer requests cash/transfer via existing service-request note (staff notification), retry reuses same request ID for the same unresolved action; cash instructions do not mark paid or close business session.
- Staff payment-lock route presents the chosen method only from authenticated POS118 device and an unpaid, locked table/order. Customer QR requires matching lock and order revision, correct amount, explicit manual transfer marker and no actual unresolved review/payment. Legacy auto QR review_status NULL with an attached order_id must not block transfer; NULL without an order remains blocked.
- Cashier display selection uses existing business lock, followed by a scope/revision-checked metadata compare-and-swap. Lock and presentation write are **not a single DB transaction**; verify cross-tab/device ordering and consider an atomic RPC for exact lock revision before production if concurrency is not proven. No new schema, no settlement RPC modification. INET QR is not included.
- Successful QR submission releases the customer overlay without waiting for a second status round trip; existing poll cadence unchanged. No physical-print queue/driver changes in this draft.

## Read-only live diagnosis
At inspection: branch QR cashier review off, auto-send on and auto-print on, overrides inherit. Legacy attached QR orders with NULL review: 7; genuinely unresolved: 0 in observed six-hour window. Old checkout predicate blocked those legacy orders.
Print queue six-hour snapshot (Bluetooth bridge, small sample, ACK is not physical paper):
- kitchen n=14, enqueue-to-claim p50=.91s p95=25.20s, claim-to-ACK p50=9.24s, enqueue-to-ACK p95=35.75s.
- receipt n=19, enqueue-to-claim p50=.40s p95=4.41s, claim-to-ACK p50=9.10s, enqueue-to-ACK p95=14.22s.
This is evidence of both queue pickup and post-claim bridge delay; not evidence of a specific device/driver defect. Preserve print attempt IDs, single execution, and idle poll schedule. Investigate active agent, Bluetooth connection/spool/ACK and existing wake signals with physical equipment; do not replay unknown jobs. Queue reset not included; must be transactional and only when the scoped active queue/bills are fully cleared.

## Release gate
- Source baseline guard deliberately still pins pos-sales-module.tsx; do not update fingerprints merely to pass. Independent scope review, physical POS118 cash and QR transfer UAT, cashier cross-tab and simultaneous requests, cancelled/changed/closed bill and pending-review behavior required. Verify receiver and amount against authenticated account. Test other package modes and native runtime parity. No production deploy until final CI and stable gate approval.
- Physical UAT: scan table QR, select one noodle and send; compare actual ticket line and selected ingredient; test cash request/confirmation and QR closure; choose manual transfer on POS118, confirm customer QR matches total and receiver, switch cash/unlock and ensure QR disappears; staff confirm once. Measure order commit→kitchen ticket→enqueue→claim→ACK→paper with sample and no duplication; receipt and payment notice separately. Use designated test context, never add new orders or perform transfers without owner approval.
- Rollback: retain baseline main and prior Vercel production; source branch is unmerged. The approved eight-product selection change is independent and can be reverted to false/max0 only with explicit owner approval.
