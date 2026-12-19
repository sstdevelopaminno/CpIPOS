# CUSTOM Restaurant / Franchise — cashier release candidate

Scope: restaurant CUSTOM entitlement and explicit branch grant/allowlist only.
Keep the existing CpiPOS Vercel project, domain, authentication and CpiPOS-001
database. No separate tenant database, APK update, or automatic kitchen dispatch.

## Integrated workflow

- Dine-in/takeaway: edit on-device cart quantities immediately; choose the first
  configured ingredient included in the regular/special price; calculate additional
  portions from authoritative ingredient configuration; persist on explicit action.
- The cashier confirms only the food delta (including cancellations). Food tickets
  use the receipt printer route, separate identity, one claim, and no drawer command.
- Cash/manual transfer uses existing payment and receipt flows. Validate the exact
  persisted bill revision and corresponding preparation snapshot. Payment waits
  for the preparation printer ACK; an exhausted failed job must be inspected.
  Active payment-dialog polling stops after eight checks and allows closing or
  manually checking; no background polling acceleration.
- Owner/manager can confirm a physically checked complete slip or explicitly
  request one labelled copy of the exact saved food delta after checking the original did
  not print. Old jobs remain immutable; resolutions retain actor, timestamp,
  original/replacement IDs. No reprint of live/claimable jobs or stale confirmations.
- No INET QR checkout or legacy offline replay in this scoped release. Other
  tenants and Optical/Restaurant QR paths remain on existing behavior.

## Mandatory release gates (not a claim of passage)

1. Review exact PR head, required CI, Auth harness, synthetic PostgreSQL and
   existing Optical/QR regression checks. A code review must be independent of
   authorship and must cover the shared trigger/RPC adapters and release fences.
2. Verify the intended branch/grant, ordinary/KDS-disabled mode, existing printer
   binding and catalog configuration. Reconcile any outstanding legacy table bills,
   queued orders and open shifts before enabling. No automatic activation.
3. Prepare a registered migration using the reviewed candidate SQL, preflight
   exact production schema/grants/function hashes, test the full migration and
   rollback/disable plan in a production-shaped isolated environment. Do not
   apply these source-only candidates directly to production by merely running
   the synthetic SQL workflow. Disable release flags until migration verification.
4. Follow repository production-only deployment policy (no Vercel preview).
   Confirm default-off behavior, ordinary tenant and permissions in isolated
   fixtures before a reviewed main deployment; use the controlled owner device
   and prior known-good production deployment for post-release verification.
5. Device UAT with the shop: normal/special/extra noodle quantities, table reload,
   add/reduce/delete, first/corrective food slip, terminal failure and inspection,
   exact cash/change, manual transfer, receipt, drawer, cutting, no duplicate
   order/payment/print, opening and closing shift. Measure UI response and actual
   printer start separately, target 0.5–1 second UI response; no claim of physical
   throughput until measured. Check portrait and landscape.
6. Enable only the approved branch after a controlled cutover with a rollback/
   disable procedure. The API requires both server flags, branch UUID, explicit
   entitlement grant, and database release marker. Verify runtime logs and
   cross-tenant behavior after release. If any checkout/print failure remains,
   do not hand over or advertise the new flow as active production.

## Read-only pilot preflight (2026-12-19 ICT)

Existing Vercel cp-ipos-web production alias pos.cuttingpointinnovation.com was
READY on main 041d1907e3501858d71c1e0795e1c7f621e76135. CpiPOS-001 reported
ACTIVE_HEALTHY. HUA Ramkhamhaeng 118 branch 002 has CUSTOM trial contract with
dine-in and takeaway only; one enabled receipt profile, no open shift, queued
order, or pending/printing/retrying job at the instant checked. Branch 001 is
separate and must remain unchanged. Catalog entry, branch grant, and new
choice/order/ticket/checkout tables were absent. No schema/config/data writes,
device commands, or Vercel deployment performed. Recheck on cutover.

Protected baseline gate correctly reported four changed protected paths:
pos-sales-module.tsx, pos-sales-service-module.ts, api/pos/sales/route.ts,
api/pos/payments/route.ts (the sales component and payments route also protected
by print-critical). Do not change fingerprints simply to pass CI. The owner
approved the scoped CUSTOM development/deployment; independent review,
cross-package regression and appropriate physical UAT evidence are pending.
Keep main and prior production unchanged until the change-control gates pass.

## Review remediation candidate (2026-12-19 ICT)

- P1 payment: recheck operational release authorization before dispatching any
  registered restaurant payment; DB also denies revoked explicit grants.
- P1 uncertain save: server serializes abandon against the same shift/request
  lock used by the writer. A committed request must be recovered; an absent
  request ID is durably tombstoned, so a delayed POST cannot create a second bill.
  No previously committed order or ledger entry is deleted.
- P2 table move: allowlisted restaurant route checks current POS session/device/
  shift and uses a service-only adapter around the unchanged, hash-pinned legacy
  table move function. Only the locked registered queued order obtains the
  transaction marker; the move bumps its revision, clears the marker and rejects
  an unresolved food print. Moves outside the allowlist still use the legacy RPC.
  A completed food slip does not automatically print again on a table move;
  operator must communicate the changed table to preparation staff.
- Added synthetic assertions for grant revocation, abandon/late retry,
  cross-actor and cross-branch denial, occupied target and move/revision/stock
  invariants. Exact-head CI and independent review are mandatory; this section
  does not assert they passed. Keep release flags off until registered migration
  and cross-package and physical checks pass. Do not refresh protected fingerprints
  merely to get a green CI.

## Offline registered migration packaging and history validation (2026-12-19 ICT)

- Starting reviewed candidate: `e13e962dce2484444b57e741a1a785c7e4b7feb9`.
  The existing independent review, Auth and synthetic/business regression passed
  for that SHA; new commits require their own checks. Owner authorized continuing
  the scoped release, not bypassing a gate.
- New offline-only workflow uses the repository's previously successful pinned
  Supabase CLI action and CLI version 2.99.0. It generates a single versioned
  migration filename (or verifies the existing tracked payload) with five reviewed
  candidate bodies in order, replacing only their outer transaction boundaries
  with one atomic transaction and bounded lock/statement timeout. No production
  credentials, connection, link, reset, push, repair or apply. Generated filename
  and SHA-256 must be independently verified before tracking; do not regenerate
  a registered version.
- Fresh read-only Primary migration version inventory is 401 unique entries;
  `custom-restaurant-primary-migration-history-20261219.txt` records versions only.
  The history job compares the exact PR Git tree to this snapshot; any difference
  blocks full local replay. It is not authorization to repair historical rows.
- Separate disposable synthetic PostgreSQL 17 rehearsal checks the atomic
  rollback leaves the schema and data unchanged, then installs the complete
  package with no entitlement grant, no order/payment/print/stock activity, and
  no public permissions. This supplements the staged business tests and does
  not establish equivalence to the production schema. Production-shaped isolated
  rehearsal, actual current schema/grants/hash preflight, Change Control,
  independent relevant physical UAT and final CI remain required. Do not apply
  this migration on Primary merely because the packaging job passes.

Offline generation provenance: exact HEAD `0437e34d86bd395024d10af78626497396b78f06`, Actions run
`50357983543`, job `155352272969`. Generated filename:
`supabase/migrations/20261218181337_custom_restaurant_franchise_dormant.sql`.
SHA-256: `831c358d8749b506e9529c8afa75d66e89473048f80626542455b1fdd989f754`.
Atomic synthetic rollback + dormant installation passed (job `155352273994`).
History comparison failed closed (job `155352273399`): Primary=401,
Git historical=293, missing=224, extra=116, duplicates=0. This is an existing
history divergence, not a failed candidate SQL statement. Do not run full
migration replay, CLI repair or db push against Primary. The tracked package
is a dormant release candidate, NOT an applied migration. Production-shaped
isolated validation and reconciliation of provenance remain mandatory.

## Catalog-shaped isolated regression follow-up (2026-12-19 ICT)

Read-only catalog preflight against CpiPOS-001 (no business rows or password
queries): all 4 immutable legacy function fingerprints in the registered
migration matched; 25 prerequisite tables and 215 fixture-referenced columns
were present. Seven fixture columns used text rather than the live enum types
(shift/order status, printer role/connection type, print job status). The live
stock movement enum has additional labels. Primary's scoped order request,
stock request, print idempotency and queued dine-in indexes are partial unique
indexes, not blanket UNIQUE constraints. The print-job retry count and
session status check constraints were also verified from the catalog.

Align only the two existing disconnected SQL fixture files to these verified
metadata facts; preserve all synthetic rows, existing tests and gates. This
is an incremental production-shaped compatibility check, NOT a full schema
snapshot or proof of equivalent grants, foreign keys, defaults, trigger set,
RLS policies, data, migration history, or physical UAT. The registered candidate
payload remains unchanged (SHA-256 831c358d8749b506e9529c8afa75d66e89473048f80626542455b1fdd989f754).
Do not interpret this as migration apply, approval to change roles, or release
activation. Protected schema-only run 50367768197 failed authority parsing;
no dedicated restricted schema login exists, and the provider read-only role
has BYPASSRLS. Do not use that role or grant broad SELECT just to dump schema.
Full production-shaped validation, history reconciliation, Change Control,
final CI and applicable physical UAT remain mandatory.
