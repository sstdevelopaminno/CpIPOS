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

## Increment 3 — existing PRIMARY pricing path (candidate, dormant)
- Exact previous head 467ac90a426a7ece7d6d86d8ed8c519de3bc1389: both CI and
  isolated Auth workflows passed; review had no findings.
- Read-only PRIMARY confirmed 7 eligible ingredients, no private price table,
  CUSTOM active package, both stock navigation entries enabled, primary/idle/
  unlocked lifecycle, active unlocked POS-118. No customer data or prices changed.
- Added an explicitly default-off server flag POS118_INGREDIENT_PRICE_EDITOR_ENABLED,
  exact scope-only mount in the existing ingredient table and same-origin
  authenticated API/adapter. Other scope returns false before new policy queries.
  The UI loads only after clicking the selected ingredient. No package, role,
  menu, QR, payment, sale, print or native settings are modified.
- SQL candidate is deliberately in docs/ops, not an auto-applied migration:
  independent review, full required schema rehearsal and explicit install approval
  are still required. It creates only a dedicated service-role price table,
  scoped guard and invoker RPC; no existing function replacement or stock-cost
  writes. It uses an ingredient FK and same-statement current session, role,
  device, entitlement, menu, lifecycle and ingredient checks; never trusts
  request-supplied tenant, role or session ID. No anon/authenticated grants.
- PostgreSQL 17 synthetic fixture tests unset/zero/save/read, invalid price,
  other tenant/branch, archived/pseudo ingredient, stale membership/session,
  locked device, menu denial, non-CUSTOM, non-primary lifecycle, and unchanged
  costs. CI runs isolated and does not use customer data, credentials, QA branch
  or production access.
- Next gated increment: cashier option popup with server-derived scoped prices,
  authoritative atomic totals/stock and receipt evidence. Do not use client
  calculated totals as checkout authority. No physical sale/print is certified.

## Increment 4 — scoped cashier ingredient picker source (review only)
- Prior exact head c2c179c1221ec3a8b86cf5c5f858c2962f309520: CI, Auth and isolated
  PostgreSQL 17 workflow all PASS. Code Review completed without findings;
  separate Security Review status is still unconfirmed.
- Read-only PRIMARY schema confirmed products/recipes/ingredients scope columns,
  20 active products with eligible recipes, at most seven ingredients per recipe.
- Additive read-only candidate RPC uses exact current session/device/branch/tenant,
  current Owner/Manager/Staff branch role, active CUSTOM, Primary lifecycle,
  active product and scoped recipe/ingredient joins; only server service role may
  execute it. Null means unset, zero explicit free; never use inventory cost.
  No data-changing SQL, no changes to the previous reviewed SQL bytes.
- Default-off dedicated GET route and unmounted picker source: bounded read,
  quantity +/- per ingredient, cancel/retry, first selected portion included,
  selection consists only of ingredient IDs and quantities. Display surcharge
  is explicitly a preview; the future order path must re-read and validate
  actual configured prices, recipe quantities and stock atomically.
- Picker is **not mounted** in existing shared cart or popup. Do not enable
  POS118_INGREDIENT_CHOICES_ENABLED or install either SQL candidate on live
  PRIMARY until authoritative sale, payment and receipt integration, protected
  actual schema rehearsal, exact-head review/CI and owner Change Control pass.
  No change to core modes, other stores or native/physical print behavior.

- Independent Review P2 on 3d177781c3: regular and takeaway-only recipes can
  reference the same ingredient. Deduplicate the scoped catalog before LIMIT;
  the PG17 fixture now uses the real recipe variant uniqueness shape and verifies
  both variants produce one option. Actual order-type eligibility and quantity
  must still be validated at authoritative sale commit, not by this preview.

## Increment 5 — individually managed menu choice + authoritative line plan (candidate)
- Exact 19fb5d2608c213b10f2d1a546e9ebd7955c2393f: full CI, isolated Auth,
  PG17, and Code Review all PASS. Separate Security Review requested, not certified.
- Owner confirmed 21 Dec ICT: manager chooses the ingredient selection behavior per menu.
  Read-only PRIMARY found 21 active recipe-deduction products, 20 of them linked to
  seven regular noodle options, including non-noodle items. No active native modifier
  groups. Existing create_pos_order_tx/current_order_ingredient_requirements sum all
  base recipe rows; applying the picker without atomic reconciliation can misstate stock.
- New private per-menu policy: unconfigured preserves legacy path, explicit none /
  optional / required; manager explicitly classifies selectable ingredient IDs from
  the existing recipe. Other recipe rows remain fixed mandatory stock. No defaults or
  name-based classification. Owner/manager current exact POS-118 context and stock menu
  required to manage; compare revision with create-only revision 0 and stale-write rejection.
  A future manager screen must preview which choices are excluded and fixed before saving.
  Do not reuse or alter customer_ingredient_selection_* (QR) fields.
- Internal read-only line plan rechecks exact active session, registered device, bound
  open shift, current CUSTOM/role/lifecycle, product, policy revision, selected IDs and
  mode. Base or special price + configured integer-satang extras (first selected
  portion included); strict expected-price conflict, selected quantity x bowl quantity
  x applicable recipe quantity, fixed ingredients unchanged and takeaway-only variants
  counted only for takeaway. Reject modified/foreign choices and conflicting native groups.
  Returns a persisted-snapshot-shaped plan only; no new sale/stock/payment/print writes.
- SQL candidate and synthetic PG17 fixture only; no migration, no price/setting or
  shared trigger changes, no API or UI mount. Future manager endpoint/editor and
  cashier catalog must read this policy; future canonical transaction must invoke
  the resolver again with consistent row locks/version validation, persist immutable
  choice/financial/stock snapshots, reconcile revisions/void from ledger, verify tax,
  discount, payment and receipt, and handle idempotent retries. Never treat a read-only
  line plan as authorization to submit or deduct stock. Existing PRIMARY remains unchanged.

## Increment 6 — manager per-menu editor (default-off candidate)
- Exact prior head 686222284a9f9e1998b2e69fc5695bf0a8d46e9a: CI, isolated Auth,
  PG17 and two Codex review receipts completed without new findings.
- Adds one scoped product-row editor button for existing recipe products, with
  explicit none/optional/required mode, designated choices, fixed recipe preview
  and stale-choice warning/removal. An unset policy stays unset until explicit
  manager confirmation. No automatic classification by menu name and no batch
  changes. The same-origin, bounded JSON API invokes the existing service-role
  policy RPC with cookie-derived session and exact compare-and-set revision;
  read combines the manager-authorized policy and scoped ingredient catalog.
- New POS118_MENU_CHOICE_MANAGER_ENABLED is default off and also requires the
  existing price-editor gate (exact owner/manager tenant, branch, device, active
  session, inventory permission, CUSTOM and stock menu). Existing SQL rechecks
  current role/device/menu/product and every selected recipe ID. A changed recipe
  still requires canonical transaction-time validation; policy revision cannot
  substitute for locks and recipe/price version validation at checkout.
- Uncertain save requires read-back before retry, no automatic write replay.
  No cashier picker mount, stock deduction, payment, receipt, shared price logic,
  native change, migration, production SQL, flag activation or deployment.
- Local selected tests cover unset vs none, modes, duplicate/foreign-shaped
  request fields, CAS confirmation, stale/fixed classification, scoped mount
  and API boundary; full remote CI/Auth and independent review remain required.

## Increment 7 — cashier quote and isolated settlement rehearsal (candidate)
- Default-off POS118_CASHIER_QUOTE_ENABLED also requires POS118_INGREDIENT_CHOICES_ENABLED.
  Server-only verified session, exact POS-118 scope and sale permissions, feature check;
  SQL independently rechecks active CUSTOM, device, session, current role, shift and recipe.
- New catalog honors explicit manager none/optional/required, order type and normal/special
  price. Unconfigured stays distinct. Only designated applicable recipe IDs are choices.
  No missing price default; first portion free, later portions use stored satang rates.
- Unmounted cashier picker requests a fresh server quote after explicit confirmation.
  Strict selection and response checks, price/policy conflicts require reread, cancellation
  and bounded request. Quote contains exact line amount and proposed stock quantities;
  client-supplied money is a stale-price check only. No shared POS cashier mount or cart write.
- PG17 fixture verifies role/scope, none/optional/required, order type, stale amount,
  and isolated temporary-table settlement: one exact payment/receipt total, selected and
  fixed inventory deductions, retry and rollback on insufficient stock or amount mismatch.
  Temporary fixture is intentionally NOT the real production checkout, tax, discount,
  stock ledger, payment or receipt path; there is no production data mutation.
- Remaining hard gate: authoritative canonical order transaction integration, immutable
  stock/price snapshot and revision/void/refund/retry consistency, multi-line totals and
  actual discount/tax/tenders/receipt, exact-head tests/independent review, approved
  install, physical UAT. Never enable this picker or quote flag on the active store until
  those are complete. No shared canonical function, runtime mount, printer, APK or live DB change.

## Increment 8 — dedicated order transaction, canonical payment/void rehearsal (candidate)
- Exact prior head d185a06b53c393dc13e66bf8c93a34dcbc22e749: CI, isolated Auth, PG17
  and Code Review PASS. User directed actual sale/stock return/payment/receipt
  integration only for HUA branch 002 / POS-118. Scope is source-only until all gates.
- Read-only PRIMARY schema verified existing price trigger rejects price increments
  outside base/special or native modifiers; existing create RPC deducts every recipe row;
  existing payment RPC allows one satang tolerance and void restores sale-deduction
  ledger but can delete payments. Actual scoped branch has no tax-setting row
  (canonical default disabled), and neither private price nor policy table installed.
- Candidate dedicated service-role transaction uses actual order, order_item and
  stock_movement table shape, live scope/shift/product/recipe locks, request-specific
  advisory lock and replay comparison, authoritative plan recomputation for every line,
  persisted line and order snapshots and atomic per-choice/fixed stock movements.
  No use of legacy create then correction. Price guard extension is exact current
  pg_get_functiondef MD5 checked before any replacement; retains all other bytes,
  one-use transaction/order/item/product/quantity/price/snapshot permit only for
  exact scoped service-role insert. Legacy revision/append on stamped orders fails closed.
- Candidate payment calls the actual canonical payment transaction after exact satang
  comparison; unpaid void uses canonical ledger restore and rejects paid orders. No
  transfer/refund override, printer job, native/API mount or production SQL. Test fixture
  includes actual catalog guard, financial pair trigger, payment and void definitions
  with disposable representative canonical tables. This is not full schema rehearsal;
  production table-session/kitchen/permissions/device/native paths are not certified.
- Limited to configured recipe products, dine-in/takeaway, tax disabled, cash tender
  and manager unpaid cancellation. Mixed unconfigured/non-recipe carts, full existing
  tax/tender/discount authorization, table revisions and paid refunds, receipt rendering,
  hardware, actual session/table/kitchen/reconciliation, cross-package regression and
  concurrency/load remain gates. No automatic install, activation, merge or deployment.
  Rollback: leave flags off; review exact shared guard fingerprint and retain previous
  known-good deployment. Do not rollback financial records or replay print attempts.

## Increment 9 — address lifecycle transaction Review P2 (candidate)
- Prior exact head 750d2439722524eed280ff48a1c5f3fcb02612a1: CI, Auth and PG17 passed;
  reviewer identified three P2 blockers. This revision addresses those before activation.
- Dedicated order create/pay/unpaid void now share the same scoped session/device/open
  shift/branch lock sequence before table/order/catalog/ingredient locks. Fixture uses
  a real stock movement branch FK. Cross-legacy concurrent operations and production
  lock/load testing are still required; branch serialization is not a universal lock fix.
- Existing order replay/settlement/void use immutable order scope plus fresh registered
  session, current membership/role, device, open shift and entitlement, not current
  product eligibility. Deactivated menus remain payable and restorable; staff void
  remains blocked. Canonical API sale/cancellation permissions still need integration.
- Reject exact zero-total sales before any writes until zero-tender settlement has a
  reviewed canonical implementation. Reject a different cash request group/method
  for an already-settled bill. Test zero-price, full discount, zero quantity, inactive
  menu retry/pay/restore, locked device, closed shift and staff void on disposable data.
- No real API/cart/receipt execution or production mutation. Mixed carts, paid refunds,
  cash received/change, permissions, print routing and physical UAT remain open gates.
- Candidate exact cash settlement now requires actual cash received separately from
  amount due and computes server-side change in the same transaction; mismatched
  received cash on replay is rejected. Reconcile persisted line snapshots, subtotal,
  discount, tax, canonical payment, cash received and change before returning a
  receipt-data snapshot; deliberately no print enqueue or physical receipt evidence.
  Fixture tests 188 baht less 3 discount = 185 due, 200 cash, 15 change, replay and
  inconsistent receipt rejection. Real receipt layout/queue/hardware remain gates.

## Increment 10 — mixed cart, unpaid takeaway replacement, routed receipt adapter (default-off)
- Previous exact head c1879c44f0055da63e41df56175830b1a38b7376: CI, isolated Auth and
  PG17 PASS; first Code Review no findings. Subsequent review summary marks an old
  zero-total finding unresolved; this increment explicitly rejects both a zero
  displayed due and a computed zero due before any order/stock writes, with
  independent positive-client-total bypass coverage. Separate security review
  receipt still not established.
- Read-only PRIMARY: 21 active non-combo recipe-deduction products, all have
  recipes; zero active native modifier groups in exact HUA 002. No data changed.
- Revision 0 is only truly unconfigured recipe products (no policy row), with
  zero selectable choices; re-read the catalog and deduct the existing fixed
  recipe rows and applicable takeaway variants exactly as the canonical recipe
  requirement (per-row rounding). Configured policy revision remains mandatory;
  a configured line cannot downgrade to revision 0. Mixed lines share one
  authoritative transaction, immutable snapshot, stock ledger, discount and cash.
  Unit-only/non-recipe/combo/native modifier products fail closed; not present
  in the observed target catalog. No new automatic classifications.
- Synthetic unpaid takeaway replacement adapter retains original order and
  ledger, uses canonical unpaid void then authoritative create atomically,
  records unique private replacement link, detects changed replay and rolls back
  restore if new quote/stock fails. Only same active owner/manager session and
  same shift; paid bills and dine-in edits remain blocked. This is NOT an in-place
  production edit, not wired to customer API: real PIN approval, table session
  references, kitchen dispatch/cancel and audit must be integrated before release.
  Existing paid refunds require a separate canonical fiscal/financial reversal
  that preserves payment evidence; never call the void RPC on a paid bill.
- Added default-off server-only POST /api/pos/pos118-checkout, gated by unique
  POS118_ORDER_TX_ENABLED plus existing quote/choices flags. It uses verified
  cookie session, exact tenant/branch/device, feature, permissions, device policy,
  matching API auth, bounded same-origin JSON, and canonical candidate create/cash.
  Only takeaway + single cash tender with disabled tax; no frontend cart mount,
  no refund/void/revision endpoint, no public direct RPC, no live enable.
  Validates committed receipt snapshot (including paid timestamp and exact line,
  cash/change totals) then delegates new payment only to existing
  queueRoutedSalesReceipt with canonical route-specific deduplication and
  dead-letter/queue-depth handling. No unknown-spool auto replay. Deferred queue
  does not claim paper was printed; physical UAT and lost-enqueue recovery remain
  required. Kitchen/table, cash drawer, transfer, promotion/discount authorization,
  refund and full stable-package regression remain activation blockers.
- No protected existing UI/API/renderer or fingerprint touched; no migration,
  live flag or database changes, merge, Vercel Preview, production or APK deployment.

## Increment 11 — full cash refund with explicit optional return stock (candidate)
- Exact dd2e2269b789a33b3285f0470b48f096c7a48d7b: CI, isolated Auth, PG17 and
  Code Review passed. Separate security review is not yet certified.
- Owner decision: full bill first, manager chooses whether to restore stock;
  retain original payment record. Read-only PRIMARY confirms no generic refund
  RPC or refund approval_action enum; existing cancel_bill is queued-only and
  canonical legacy void deletes payments. Never use either to refund paid sales.
- New isolated refund candidate records one full confirmed cash refund against
  one original immutable paid POS-118 order/payment, with exact active
  owner/manager scope, current refund shift, reason, explicit return_stock,
  terms-bound expiring single-use refund approval, unique request and original
  payment/order keys. Approval table is private and service-only; real manager
  PIN issuer/permission and cash-out confirmation workflow are not implemented
  or exposed by this candidate. Never reuse cancel_bill PIN for a refund.
- Reconcile original committed receipt and every selected/fixed stock deduction
  with immutable line snapshots. Optional stock restoration only from actual
  deduction ledger, with separate refund-specific movement references; original
  payment, receipt, gross sales and stock history remain. Duplicate same request
  reads original refund, conflicts reject, consumed approval and stock restore
  rollback together. Refunded order/payment guards block legacy deletion and
  payment replay. Scope is cash only; partial/transfer/other-order refunds blocked.
- Isolated current manager shift summary reconciles candidate gross cash payments
  and recorded refund cash outflow, including across shift boundaries. It is not
  a complete cash drawer or tax/accounting report. Integrate refund receipt,
  accounting/sales list/shift-close net totals and cashier/PIN workflow before
  enabling; physical cash hand-over is manual and must be confirmed, not
  automated by this RPC. No production mutation, schema install, flags, native
  change, merge or deploy.
- Synthetic tests cover both decisions, staff denial, full-only, expired approval,
  terms mismatch, stock ledger corruption rollback, exact replay, repeat refund
  rejection, original payments intact, legacy void/payment deletion guard,
  470 baht gross / 470 refunded / 0 net candidate cash.

## Increment 12 — owner-approved original cashier entry (dormant takeaway cash)
- Owner approved the narrowly scoped cashier/payment/receipt/shift integration
  for HUA 002 / POS-118 only, with required Core/CUSTOM/Android regression and
  physical UAT before Production. Prior exact 60c0e40b97f46e148d273c6a082b72aa669b3397
  passed full CI, isolated Auth and actual PG17 including refund reconciliation;
  independent code review for that head is pending at this writing.
- Use original /preview/pos entry with an exclusive POS118 component mounted
  only with four explicit default-off flags plus exact verified tenant, branch,
  device ID and code. Other POS controllers, protected shared manifests,
  renderer and device agent unchanged. No Vercel Preview or flag activation.
  Exact target on authorization or catalog failure denies instead of falling
  back to the legacy cashier. Existing direct legacy API/native fences still
  need reviewed integration before this mode is released.
- Bounded SQL catalog rechecks active CUSTOM session/device/open shift and
  rejects incomplete/unsupported active catalog; fixed/selected menu lines
  share one server-authoritative create request. Supports special price and
  mixed recipe menu, explicit cash received and server change. Discounts
  remain disabled at the new API until canonical discount authorization.
- Client retains exact pending create/payment request IDs in sessionStorage
  before network mutation; explicit same-request retry only; lost/invalid
  state fails closed, existing completed/cancelled order cannot reopen for
  payment, confirmed receipt is reconciled client-side. Request is also bound
  to the hash of verified session and shift; no browser-supplied scope trusted.
  Paper-print state is deferred/check-existing, never claimed as printed.
  Reload recovery works within same browser tab/session; cross-tab, closed
  browser/new login, manual pending-state recovery and actual receipt print
  confirmation remain activation blockers. Current UI supports takeaway cash
  only, not required dine-in/table/kitchen, bank transfer, bill replacement or
  manager refund UI. No migrations/production data/secret/native changes.
- Next gates: scoped manager approval issuer, refund/void API, UI integration,
  actual net shift totals/receipt, direct legacy write fences, physical UAT,
  exact full schema rehearsal, independent security, final CI and production.
- Exact refund head 60c0e40 Code Review completed with P2: an overlapping
  payment INSERT could see the uncommitted refund marker as absent. Revised
  scoped payment guard takes the canonical parent order lock before reading
  marker, including on INSERT; outside candidate HUA orders no lock added.
  Added disposable dblink two-connection rehearsal (refund uncommitted,
  second payment INSERT waits, refund commits, INSERT rejected and one
  original payment/one refund remain). No live extension or install.

## Increment 13 — exact manager PIN refund endpoint + definitive re-quote recovery
- Prior 0ecd68d062933617a7b3372f81f9b518df3b0564: PostgreSQL17 and Recycling
  synthetic PASS (including overlapping refund/payment insert race); CI
  typecheck caught a JSX delimiter, and Code Review found P2 stale-create
  recovery. Corrected JSX. Dedicated API returns a definitive re-quote signal
  only for known transaction-roll-back errors after the prior-order lookup;
  no such signal for retry conflicts or uncertain responses. Client restores
  cart from exact pending request even on reload, requires fresh choices on
  every stale line, refreshes catalog; unknown writes stay locked.
- Candidate manager-only refund endpoint is gated by the four POS118 flags
  plus separate POS118_FULL_CASH_REFUND_ENABLED (all remain off). Requires
  verified exact session/branch/device, own owner/manager role, explicit
  stock choice, reason, full amount, manual cash-returned confirmation,
  same session recovery binding, and actual bcrypt PIN from the manager's
  protected profile, no shared PIN action or dev fallback. DB issues and
  consumes scoped approval atomically with refund, retains original payment.
  Failed PIN attempts persist in independent private per-manager window
  counter, max five verifications/60s; exact recorded retries return the
  same refund without a second cash outflow. No payment gateway automated.
- Tests use only synthetic PIN/hash and disposable pgcrypto extension. No
  actual customer PIN logged/read by agent; no production extension/migration.
  Manager refund UI, manual cash handover/recovery operational workflow,
  all accounting/shift close reports and physical printer certification
  remain to be integrated before release. No protected manifests changed.

## Increment 14 — security review legacy mutation fence (default off)
- Previous verified head b7f8578e90911166f0eedc28039fd25938e9f77a:
  four workflows green, Code Review no findings, independent Security Review
  finding 5003632124: direct authenticated legacy order and payment APIs bypass
  the exclusive UI. Owner-approved exact HUA 002/POS-118 scope only.
- The exclusive master flag now blocks the verified exact device on legacy
  order/sales creation, payment, INET QR, slip verification, notice, cancellation,
  manual ingredient adjustment, kitchen dispatch, dine-in clearing, bulk shift
  bill clearing, table open/move/cancel/payment lock and QR issue/review. No
  browser-provided device identity, no extra network requests, no unscoped
  fallback. Master-on with incomplete subordinate flags fails closed. Unrelated
  sessions and read-only paths preserve existing behavior. POS118 canonical
  endpoints are not blocked. Explicit 409 directs operator to canonical flow.
- Exact changed protected paths and new print-adjacent fence dependencies are
  recorded in the shared/print-critical manifests, original provenance retained;
  no print renderer/transport/geometry change. Rollback before activation:
  leave all flags off; after any experimental activation, stop sales and
  reconcile unsettled immutable orders before reverting (never blindly replay).
- Local targeted 42 tests PASS (pure scope/mutation-route contracts + existing
  POS118 tests); existing auth VM suite expanded for both flag states and
  mismatched identities, requires installed TypeScript in full CI. Exact full
  CI, independent code/security review and Core/CUSTOM/native/physical UAT are
  pending on new SHA. No live data, migrations, flags, merge or deploy.
- Remaining release blockers: protect candidate order lifecycle against
  cross-terminal/other service paths (including provider callbacks and shift
  close); completed manager refund UI and cash handover, real unpaid revision,
  dine-in/table/kitchen, tender integration, net shift close/report/receipt,
  complete schema rehearsal and physical UAT. No feature activation from this
  fence alone.

## Increment 15 — scoped database lifecycle write fence
- The exact source checkpoint d7ebf768cd8c14e963e637c382c2fb8a30fd6c19 adds
  the master-flag API fences; its actual PG17 and Recycling workflows passed.
- The candidate database now guards existing POS118 stamped orders even if a
  legacy service, another terminal or provider callback uses the general
  transaction RPC. Transaction-local, private lifecycle permits are issued only
  inside the exact scoped cash/void adapters; cash insertion matches amount,
  request group, method and actor. Protected payment rows cannot be updated or
  deleted. A financial state update (including a no-op legacy replay) requires
  the permit. The canonical SECURITY DEFINER RPC invocation is intentionally
  validated by the permit, not its effective database user. Preserve scoped
  order identity/device/cashier/channel, immutable line snapshot, original
  receipt and existing refund marker path; no new restriction for ordinary
  orders. Permit deletion occurs before response; rollback clears incomplete
  work. Refund/payment guard lock order remains authoritative.
- Disposable PG17 coverage added for direct legacy payment, void/rollback,
  replay, payment update/delete, overwritten cash/change, permit ACL and
  absence of residual permits. Full exact-head CI and independent review
  required; no live schema install, external provider calls, migration, flags
  or production action. Full live schema trigger compatibility, shift close,
  manager UI and physical UAT still block release.

## Increment 16 — review remediation: legacy sales list and confirmed recovery
- Review findings P1: legacy sales-list PATCH/DELETE now use the exact authenticated
  exclusive-sales fence and return its scoped 409; GET/read access and non-target
  behavior unchanged. Candidate order lifecycle also remains guarded in SQL.
- Confirmed cash recovery now persists the original validated cash request, not a
  history-only dead end. After reload the cashier explicitly checks the identical
  request and receives the canonical receipt; it never automatically collects cash
  or reprints. A new bill requires confirmed receipt evidence and no in-flight write.
  Unconfirmed or unrelated history remains locked pending reconciliation.
- Source regression suite 44/44 passes (Node TypeScript stripping; separate VM
  auth test requires full dependency install in CI). Git diff check clean. Exact
  new-head CI/reviews still required. No production migration, flag or deploy.

## Increment 17 — manager unpaid takeaway revision candidate
- Connect existing atomic replacement RPC to the guarded checkout API and
  manager/owner-only same-session UI. Preserve the old immutable bill until
  void/stock restore and new bill creation commit together. No direct order
  or payment writes. Staff cannot invoke the replacement API. Require canonical
  sales and sales-list permissions, scoped device/session/shift, no discounts.
- Keep the original ready request in persisted recovery, require fresh quote of
  each carried-forward line, and allow abandoning the editing cart before write.
  Requote after a definitive SQL rollback; any unconfirmed outcome stays locked
  and may only retry identical parameters. Replacement replay returns the current
  replacement status and total; never reopen completed/cancelled as payable.
- Source regression suite 46/46; PG17 tests extend atomic replacement and paid
  replay coverage. Full CI/review, physical Android, live schema compatibility,
  independent cancellation, manager refund/payout UI, dine-in/table/kitchen,
  transfer, net shift close and printing UAT still required. All flags remain off.

## Increment 18 — manager pre-authorized cash handover and refund UI
- Exact prior head bb6fe88: four GitHub workflow runs passed (CI, PG17,
  Recycling synthetic, isolated Auth). No production rollout.
- Default-off manager panel looks up exact candidate POS118 paid takeaway
  receipt number, shows authoritative full amount, requires explicit stock
  choice, reason and own PIN before any payout. Durable order/request-unique
  reservation locks terms and shift before handover. Only newly committed
  reservation response may display a first handover instruction; retry or
  reload explicitly requires reconciliation and never automatically pays.
- Finish requires exact active session/actor/shift/terms plus explicit proof
  of physical cash returned, records original payment/receipt and optional
  stock restoration atomically. PIN is never stored in browser or ledger.
  Pending reservations continue across timeouts; no automatic expiry/release.
  Same shift close/delete is blocked while unreconciled; operational recovery
  across a revoked/expired session must be designed before rollout.
- Read-only candidate gross cash minus recorded cash refunds, including pending
  handovers, exposed to manager; NOT complete drawer/legacy/tax/close totals.
- Source regression 48/48. SQL fixture extended for authorization before
  handover, changed terms, competing request, replay, PIN throttle and pending
  shift closure. Exact new-head PostgreSQL/CI/review required. No production
  install, flag enablement or external cash disbursement.
- Still required: unpaid cancellation UI, dine-in/table/kitchen and non-cash
  integration, cross-session recovery, complete shift accounting integration,
  full actual schema rehearsal, physical Android/printing UAT and final gates.

## Increment 19 — exact same-shift recovery after manager session changes
- The initial PG17 run 50845708841 of 1f150c3 identified a numeric-to-integer
  cast in lookup fixture (JSON numeric 2500.00). Normalize authoritative lookup
  amount to integer satang; keep all other ledger arithmetic unchanged.
- Pending lookup returns only exact candidate bill and original terms in the
  same open POS118 shift. A different manager session requires its own bcrypt
  PIN/rate limit to append an immutable recovery claim. All claim/replay
  responses are duplicate/reconciliation only; never a second handover.
- Finish accepts original manager session or authorized claim, locks original
  order, records actual confirmer; an already committed exact same-shift
  request returns existing ledger regardless of which authorized session
  finished. No new payment or stock restore on retry.
- Synthetic tests exercise new session with no claim, bad PIN, valid claim,
  pending summary, exact retry, and PIN throttling. Source tests 48/48.
- Pending handover with no confirmed payout still requires explicit operational
  reconciliation; there is no automatic cancel/release. Complete close totals,
  dine-in/table/kitchen, non-cash, unpaid standalone void and physical UAT are
  not released. Re-run PG17 and full CI/reviews before activation.

## Increment 20 — standalone unpaid takeaway cancellation
- Manager/owner only, original same POS118 session and open shift, exact
  committed order/total, explicit confirmation before mutation. Reject
  replaced originals and paid orders; use canonical void/restore transaction
  and lifecycle permit. Server returns authoritative cancelled status.
- Persist immutable cancellation request before submission; replay exact
  cancelled order after reload, only start a new bill after server-confirmed
  cancellation; no automatic replay or additional restoration.
- Source suite 49/49; added PG17 cases for wrong total, initial void, exact
  retry, replaced original, and paid rejection. Previous 351f8cb PG17 and
  Recycling workflows passed. New full CI and independent review required.
- No migration/flags/production activation. Complete net close integration,
  dine-in/kitchen and transfer, and physical printing still block release.

## Increment 21 — manager whole-shift sales/refund reconciliation preflight
- Latest standalone void head f1d6894 PG17 and Recycling synthetic passed.
- Manager reconciliation now includes every completed, paid order attached to
  the exact POS118 shift (legacy and candidate), paid cash and bank transfer
  separately. Pending payments, other tenant/branch/shift and unpaid/cancelled
  orders are excluded. A cash refund from a historical sale is attributed to
  the shift in which cash was returned. Preserve unknown opening cash as null.
- Integer-satang contract checks gross less refund, opening plus net cash,
  and candidate subset; no midnight cutoff for a physical shift. Synthetic PG17
  fixture adds legacy paid and pending tenders, another branch and prior-shift
  sale refunded in the current shift. Node source suite 49/49.
- This is a read-only manager preflight, not actual canonical close, drawer
  cash movements, financial/tax report or printed close receipt. Those still
  require authoritative lock-time close integration and full-schema rehearsal.
  No production install, flags, deploy or customer transaction.

## Increment 22 — exact-device atomic close candidate (owner approved protected scope)
- Prior head 1b331004c7672b90d587f642297c75e0d2629528: four GitHub workflows PASS.
- Read-only live schema verified shifts, orders, payments, existing shift guard and
  cash drawer event columns (drawer events are command/status audit, not cash amounts).
  Existing mismatch manager approval is preserved; no live writes.
- New separate SQL candidate computes integer satang for complete physical shift,
  reconciles every completed order to paid supported tenders, blocks unpaid or
  unresolved payments and pending handover, attributes refunds to payout shift,
  and prevents closure without opening and counted cash. Exact POS118 identity.
  Share-lock financial writers and re-read under close row lock; reject stale
  preview. Preserve committed snapshot and reject post-close finance rewrites.
  Legacy shifts without candidate snapshot and other devices remain unchanged.
- Approved protected close route obtains session-derived preview before update,
  passes expected cash + snapshot, refuses auto/quick close and cleanup, requires
  explicit cash count, verifies persisted snapshot and skips generic second
  expected-cash update. Return gross original sales, separate refund and net
  cash/sales; no client authority. Fingerprint only actual approved close route.
- Synthetic fixture checks prior shift refund, stale close, open-order and pending
  payout blockers, exact counted cash, immutable closed totals and other device
  isolation. Independent concurrent and full live schema rehearsal still needed.
- No migration/production/flags; default off. History, actual receipt renderer,
  current shift UI, dine-in/table/kitchen, noncash and physical UAT are separate
  release blockers. Rollback before activation: keep flags false and abandon PR;
  after candidate data exists, do not remove protection or ledger; reconcile first.

### Increment 23 — canonical reconciliation on close/history and routed slips
- Prior PG17 run 50851832805 failed only when a decimal representation of an
  integer satang amount was parsed as SQL integer in the new close fixture.
  Snapshot values now serialize as bigint after exact reconciliation.
- Private financial-lock triggers are definer-owned (no direct execute grant);
  payment locking joins only exact target device shift, not other devices.
  Rehearse ACL, RLS and concurrent writes before any production migration.
- History and live close preview use exact session and committed snapshot;
  missing/unverified current preview prevents submitting the close from history.
  Receipt, report and export show refund outflow separately from gross sales
  and net cash. Routed reprint ignores browser HTML for the snapshot report.
- Existing noncandidate report renderer and ordinary shift behavior stay intact;
  only approved pinned files changed. No production migration, flag, or APK.
- Remaining: verify full CI and review, live schema rehearsal, other shared close
  paths, table/kitchen and noncash flow, Android physical payment/receipt UAT.

### Increment 24 — review finding: original settlement evidence
- Review of 5522e40487 found legacy PATCH could change paid_total, cash_received,
  change_amount, and payment completion fields before payment deletion failed.
  Include settlement and receipt identity/financial fields in shift fencing;
  block line edits on a committed snapshot, preserve refund metadata-only update.
- Test rejected settlement-only update and closed line edit. Existing other-device
  fixture remains in place. All changes candidate only; no production action.

### Increment 25 — shared close print compatibility regression
- Exact 0fbde3f9: SQL, Recycling PG17 and isolated Auth PASS; main CI Test
  2360/2361, sole failure shift-product-print-summary existing close caller
  contract. Typecheck succeeded. Codex review reported no major findings.
- Restore the common close caller's ordinary time-windowed completed-order list.
  Exact POS118 immutable snapshot renderer already discards the advisory list and
  reads every completed order from its physical shift, covering midnight.
  No test weakened; assert both the existing caller and snapshot override.
- Scope is the prior approved protected close route only; no new migration,
  production configuration, deployment or physical print request.


### Increment 26 — preserve ordinary routed report selection contract
- Exact bc50e0d main CI failed the next assertion in the same existing source
  test; Typecheck/Lint, Recycling and POS118 PostgreSQL passed.
- Make the snapshot-specific full-shift list the explicit outer condition,
  with the original ordinary fallback expression unchanged. No behavioral
  change to either path, no existing test modification. Re-pin only the
  previously approved shared routed report source.
- No production migration, deployment, flag or native device change.


### Increment 27 — approved thermal slip pin across protected CUSTOM manifests
- Exact d87986e9: all main Vitest tests, Typecheck, Lint and schema drift passed;
  release preflight 141/142 failed on the still-old CUSTOM pin for the same
  scoped thermal slip approved in increment 23 (print-critical already pinned).
- Independent comparison of prior vs current thermal renderer without scoped
  refund input: byte-for-byte equal for 48 combinations (58/80 mm, opening/
  closing, TH/EN/LO, counted/not counted and THB/LAK). Existing 5/5 snapshot
  contract tests verify the new values only with the scoped refund argument.
- Reviewed all six remote manifests against exact tree; precisely this one
  CUSTOM entry differed. Align that entry only, no source code change, no
  removed or weakened gate. Preserve prior baseline commit and rollback plan.
- Physical Core/CUSTOM/Android UAT and independent review are still required.
  No merge, live migration, flags or deployment.

### Increment 28 — canonical dine-in table lifecycle rehearsal (not enabled)
- Exact prior 8e3fca69: CI, isolated Auth, Recycling and POS118 SQL 4/4 PASS;
  automated review no major findings. Production remains baseline #814.
- Read-only PRIMARY inspection confirmed the existing BEFORE order/session lock,
  initial autosend guard, AFTER order/session binding and terminal table guard,
  plus the partial unique active-session index. Previously the synthetic fixture
  did not execute these actual existing bodies. Captured those four verbatim
  in the disposable fixture (no PRIMARY replacement).
- Extend candidate order transaction only for a previously available table with
  no active bill or QR session: create exact session, bind via the canonical
  triggers, verify linkage, immutable order metadata and stock in one transaction.
  If attachment, stock or price fails the whole order/table transaction rolls back.
- Terminal cash/void closes only that exact linked table session within the
  canonical transaction, then releases the table. Old request retries verify
  historical terminal state rather than freeing a subsequent customer's table.
  New guard fences legacy changes to candidate session identity/state and blocks
  active QR only on candidate sessions until QR delta integration is reviewed.
- Added synthetic tests for table attachment, occupied table rejection, guarded
  legacy session mutation, QR rejection, cancellation/release, cash settlement,
  bill retry after reuse and stale-table rollback. Local Node source suite 54/54
  (staff harness requiring TypeScript not installed in local partial checkout).
  PG17 and full exact-head CI/review still required.
- The existing API/UI is still explicitly takeaway-only and flags remain OFF.
  Need canonical kitchen dispatch and delta/cancel, table bill revision/UI,
  concurrency/full-schema rehearsal (including remaining live trigger bodies),
  transfer policy, real hardware and Android/Core/CUSTOM UAT. No SQL migration,
  Production deployment, flags, native update or live transactions.

### Increment 29 — table payment-lock review finding
- Review of 14186ae found inverse row locking against the existing legacy
  set_table_payment_lock_tx (session -> table -> order) from another POS.
  The prior PostgreSQL fixture passed but did not exercise that competing RPC.
- Prelock only the immutable candidate session, then its current table, with
  NOWAIT before locking the order or performing settlement/stock writes.
  Historical retries lock the historical session only. Retain fail-closed
  final checks; no modification to the ordinary RPC or other tenant paths.
- Capture the canonical RPC read-only and test two independent PostgreSQL
  connections holding its initial locks, cash and void failure, free order row,
  actual legacy guard rejection, and successful exact retry after rollback.
- Existing kitchen routing preflight found no active zone/rule or product route
  in the target branch. Existing enabled receipt profile does not prove actual
  printer availability. Kitchen destination and transfer confirmation require
  operational decisions; no database migration or production activation.

### Increment 30 — canonical kitchen event / original route cancellation rehearsal
- Exact prior 4e4b7c56: CI 50954125742, PG17 50954125633, Auth
  50954125712 and Recycling 50954125755 PASS. The two-connection table
  lock fix is verified; automated review receipt for this exact head was
  not yet available when this increment began.
- Read-only PRIMARY audit found both the order-cancellation routing and
  terminal-dine-in kitchen/print triggers. The earlier synthetic schema
  did not include them. Existing cancellation re-routes using current
  config even when the order was never sent to kitchen; terminalization
  supersedes pending kitchen print on completion/cancellation.
- Add a **separate rehearsal-only kitchen candidate**: deterministic first
  event, canonical enqueue, exact full line coverage, atomic rollback if
  any route missing, immutable private original zone/quantity/name/note
  evidence, scoped ticket-insert permit, full void using original
  ticket/zone/quantity, no ghost cancel for orders never dispatched.
- Fingerprint-check and patch only the candidate branch inside the existing
  order-cancel trigger; preserve the ordinary trigger byte-for-byte outside
  that branch. Capture exact canonical kitchen functions/triggers in the
  disposable fixture. No applied migration. No runtime flag/API change.
- Provisional fail-closed dine-in settlement until all dispatched lines are
  ready because earlier payment would cancel pending kitchen work through
  existing terminalization. Needs owner/operations decision before release.
  Kitchen-backed takeaway replacement rejects atomically until delta/round
  integration is ready. No kitchen print queue or physical replay added.
- Tests: missing/partial route rollback, two-zone mixed order, legacy new
  insertion fence, deterministic replay after route edits, original-zone
  full cancel incl. existing terminal trigger on pending jobs, duplicate
  cancel, ghost suppression, blocked revision, unfinished/ready settlement,
  ordinary same-branch cancellation path, no accessible private ledger.
- Kitchen destination and actual printer remain unconfirmed, no active
  kitchen config in the scoped branch. Need safe exact job creation and
  reprint boundary, table/delta UI, bank-transfer decision, concurrency,
  full schema and physical Android/Core/CUSTOM UAT before activation.

### Increment 31 — first-table cashier candidate (not released)
- Increment 30 PostgreSQL 17 rehearsal passed at 4ee4b039 (workflow
  50956504022, job 157308403672), including canonical kitchen snapshots,
  original-zone cancellation, retry fencing and readiness settlement.
- Adds scoped available-table catalog and same-session manager full unpaid
  cancellation with original total and canonical table lock ordering.
- Candidate cashier defaults to takeaway. First dine-in requires an explicit
  available table, authenticates the immutable server order type for tender
  and receipt, and calls the atomic kitchen creation wrapper. No new table
  rows or live kitchen configuration. Changes of order type require fresh
  line quotes. No edits of kitchen-backed dine-in orders yet.
- Existing flags plus POS118_DINE_IN_CANDIDATE_ENABLED and
  POS118_KITCHEN_ORDER_ENABLED must be true; do not set either in production.
  Keep an unknown tender request immutable, including on kitchen-not-ready.
- New tests cover strict table/catalog transport, scoped catalog exclusion,
  wrong-total void rejection, canceled table reopening and receipt type.
- Operations verification: 18 active available tables at time of read-only
  inspection; zero kitchen zones/routing rules. Do not infer destinations,
  printer IPs, bank settlement policy, or approval for early collection.
  No physical kitchen print, same-table additional rounds, kitchen delta
  edits, transfer payment, Core/CUSTOM/Android end-to-end or deployment
  acceptance claimed. All are release gates; no production writes.

### Increment 32 — recover a committed dine-in create when new sales are disabled
- Address exact a11a46e1 Code Review finding 5011024205. If response is lost
  and either dine-in creation gate is switched off, the same authenticated
  pending request now uses a service-role-only **read-only** SQL lookup.
- Require exact session/shift/device, tenant/branch, original table and
  immutable payload/amount, and original kitchen snapshot coverage. Never
  call a create/dispatch/stock RPC from disabled creation. A missing row
  (including an in-flight commit not visible yet) preserves the pending
  request; it is not assumed to be a definitive rollback. Terminal results
  go to history verification instead of reopening a table/bill.
- Rehearsal includes no prior record, queued/cancelled/completed recovery,
  changed route, invalid session, different authenticated session, altered
  table/total/line order, ACL, unchanged stock/order/ticket/payment counts.
- No change to existing active flags, printer configuration, or PRIMARY.
  Kitchen printer destination, delta orders, transfer policy, physical UAT
  and release controls remain unresolved; this does not authorize rollout.

### Increment 33 — explicit manager cancellation of orphaned unpaid bills (candidate)
- Previous exact head f098ad9921: four CI workflows PASS; automated Code Review no major findings. The earlier manager-session recovery P2 remained actionable.
- The independent default-off recovery panel and same-origin API list only candidate unpaid queued orders in the exact current POS118 open shift whose original exact-device session is expired/revoked/inactive. An active original session cannot be taken over; missing/ambiguous state fails closed. Staff cannot list or mutate. No browser-provided session, tenant, or branch identity.
- Explicit own manager PIN shares the existing refund PIN throttle, no PIN persistence. Manager must check no physical cash/transfer was received, supply reason and confirm exact amount. Lock original session NOWAIT plus canonical table/order locks; preserve immutable original cashier/session. Canonical unpaid void restores stock and releases linked table/kitchen in one transaction with append-only scoped audit. Duplicate same request/session/terms reads committed audit; conflicts reject. Do not automatically replay receipt or physically collect/refund cash. Paid or uncertain received money requires manual reconciliation; no cross-session cash settlement is released by this increment.
- PG17 fixture adds active/expired session, exact amount, no-cash confirmation, wrong PIN, paid exclusion, immutable session, retry, stock/table/kitchen and ACL tests. Node transport/source tests cover bound/strict parsing and scope. All source only, no installation, flags, production or migration authorization. Full exact-head CI/security/UAT and current-main integration remain mandatory.

- Follow-up review of f098ad9921 reported three release-blocking P1s (5015023780, 5015023789, 5015023798): cross-terminal recipe adjustment on stamped order; automatic order-item kitchen INSERT route not represented in fixture; actual Web KDS ready action changes ticket header, not item evidence. Do not treat previous green synthetic SQL as full schema rehearsal; resolve each independently and test actual canonical trigger/RPC before rollout.

### Increment 34 — actual canonical bypass guards and confirmed restaurant operation
- Owner confirmed 22 Dec ICT: food order ticket on existing POS-118 receipt printer; cashier manually confirms actual received bank transfer; payment allowed immediately following explicit food-order confirmation (no kitchen-ready wait). Preserve confirmed food queue across settlement and table release, no guessed device/profile, no automatic transfer/provider reconciliation or spool replay. This is scope/acceptance, not completed behavior.
- Two P1 corrections in candidate-only SQL: exact PRIMARY MD5 fingerprints for manual item recipe adjustment and automatic statement-level order-item kitchen routing. Manual adjustment rejects stamped POS118 orders before request/replay and after the existing locked order read; ordinary orders stay unchanged. The existing automatic trigger skips only exact scoped stamped candidate batches so dedicated explicit dispatch owns routing. No broad trigger disablement. Existing API maps the protected-target denial to 409.
- Disposable fixture includes actual canonical definitions, trigger and schema subset. Assert cross-terminal adjustment deduct/restore rejection and unchanged request/stock ledger, candidate dispatch exclusively from dedicated wrapper; ordinary staff insert still creates kitchen ticket and ordinary manual deduct/restore/retry works.
- Remaining blocker P1 readiness mismatch is superseded by owner-required immediate payment after explicit confirmation, but implementation must preserve confirmed food ticket queue independently of terminal dine-in status. Do not simply remove the readiness predicate or bypass pending kitchen work: actual canonical terminalization and physical print pipeline, manual transfer ledger, delta/round and recovery still require dedicated tests and review. No activation, live SQL, migration, merge, deployment or printer stimulus.
