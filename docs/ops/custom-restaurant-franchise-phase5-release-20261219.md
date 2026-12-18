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
