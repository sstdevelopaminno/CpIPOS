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
- Owner/manager can confirm a physically checked complete slip or explicitly
  request one new copy of the exact saved document after checking the original did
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
4. Stage a reviewed build on the existing Vercel project. Confirm default-off
   behavior, ordinary tenant test, permissions and preview UAT before promotion.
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
