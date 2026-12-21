# HUA POS-118 controlled feature restart — 2026-12-21 ICT

Owner-approved scope: HUA Ramkhamhaeng 118, branch 002, registered POS-118 only.
Base main / deployed Production: `85095468e09b0421b60e5db9db1b0c3cd32b6f91` (PR #814).
Superseded integrated draft: #812, source `626dcab2eedc905485c74015dedaf3114c4e213a`. Do not merge it
wholesale over the restored UI. This isolated increment extracts the existing
pure selection/surcharge rules and expands executable tests. There is no
runtime import, endpoint, schema, flag, price, UI, native or deployment change.

## Work order and acceptance
1. Existing UI and permissions: 18 tables; staff read/open/sell/paid close/reprint;
   owner/manager administration; accounting and kitchen unchanged. On-device
   evidence of menus, item detail popup configuration, sale and printing is
   still required. Do not change popup settings or create test sales in live data.
2. Ingredient option quantities and price: normal/special base unchanged, first
   selected portion included, each subsequent portion uses the manager's actual
   configured integer-satang price (explicit zero is allowed; null is missing).
   Independent add/remove, preserve selected order, no silent default price.
   Pure helper is not authority for client-supplied prices. Connect the existing
   UI only after a trusted server-derived scoped catalog/price path exists.
3. Manager price editing and authoritative persisted order/stock, revision,
   discount and retry safety: use narrowly reviewed changes only; verify
   isolated fixtures and current schema. Do not apply the old combined migration
   or replay historical migrations. No live writes until specific review and approval.
4. Explicit food confirmation (receipt printer route intended by owner; existing
   QR/KDS behavior unchanged for other scopes), payment, paid receipt and table
   release; preserve single print execution, no unknown-spool replay. Independently
   test both existing physical printer profiles and actual paper/cutter.
5. Full exact-head CI, independent code/security review, package regression and
   relevant physical UAT before activation. No customer interruption, preview,
   new project/DB, public APK, other store/branch entitlement or broad role change.

## Release status
This foundation intentionally has no runtime integration. No manifest fingerprint
updates or migration. Production continues unchanged; no deployment required.
Physical baseline UAT remains pending (read-only observation showed 18 active tables,
zero new staff sessions/orders/print jobs since #814 READY).

## Increment 2 — manager price editor (21 Dec ICT)
- Dedicated, initially closed editor source for one selected ingredient. Explicit
  open/read, exact integer-satang input (zero allowed, blank never defaults),
  bounded request/response, single in-flight request, abort on selection change,
  verify saved value, and read-back after an uncertain write before any retry.
- Separate scope predicate tests the server-derived active POS session, exact
  tenant/branch/device ID and code, active/unlocked registered device, owner or
  manager current branch role, inventory permission, CUSTOM entitlement and
  stock menu/selected branch. It is not wired into a live API and is not itself
  an authentication mechanism. The future server must enforce fresh facts and
  private price-write authorization.
- No route, adapter implementation, page mount, shared stock/cart component,
  pricing table, migration, flag, permission or native/print change. Existing
  Production remains untouched. The UI is source-ready, not available in the
  shop yet. Existing PRIMARY contains stock cost columns only; private price
  table is absent. Do not use cost as a selling price or guess any price.
- Source tests cover scope rejection, integer price validation, cancellation,
  timeout, no retry and unknown-save readback requirements. Physical baseline
  UAT remains pending; no actual sale or print since #814 at latest observation.
