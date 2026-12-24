# POS-118 ingredient-linked extra portions — draft, not enabled

## Owner-confirmed behavior (2026-12-24 ICT)

- Scope: POS-118, Ramkhamhaeng 118 only, no global activation; other stores,
  branches, devices, QR flows and existing historical bills remain untouched.
- First chosen noodle portion included in the selected regular/special price.
  Every additional portion costs that ingredient's individually configured
  selling surcharge; 10 THB is an example, not a default or approved uniform rate.
- Owner/authorized manager configures the selling surcharge in ingredient
  management. Keep it separate from average and last purchase unit costs.
- Deduct only the selected noodle ingredient(s), in the quantity selected,
  retaining the existing recipe amount of 1 gram per portion. Do not repair
  historical inventory movements or silently change recipe quantities.
- Example reported cart: Tom Yum special 70 + white noodle x1, Fo Yum special
  70 + flat noodle x2 (if its configured surcharge is 10) = 150 THB total.
  Stock should reduce white noodle 1 g and flat noodle 2 g, not all seven.

No rates have been approved for actual storage. Null/unconfigured must be
different from explicitly configured zero. An unconfigured rate permits the
first included portion, but prevents extra portions until a manager sets it.
The examples use fictional rates in unit tests only.

## Findings and constraints

The linked ingredient list and the cashier's manual extra-price field are not
a trusted price authorization. The transaction currently validates product and
native modifier prices, while the recipe subtraction treats linked rows as
base ingredients. A completed one-item noodle sale was observed with all
seven noodle ingredients decreased by 1 gram each. No historical adjustment
is authorized. Existing native modifier price-only proof is not a solution to
this revision: the requirement is configurable per ingredient and count, with
the correct inventory effect.

## This draft's change

A standalone pure TypeScript quote/validation contract and synthetic tests.
It accepts a **trusted** base selling price, product-linked authoritative
ingredient catalog, an explicit first/included ingredient ID, and per-ingredient
integer portion counts. Values in satang and thousandths of recipe base units
avoid floating point calculations. Results identify the charged portion count,
price, total, and selected-only inventory requirements. All values are copied
to the quote; unknown ingredients, duplicate IDs, invalid prices/quantities,
missing price for extra portions and overflow are rejected. A stale/mismatched
cashier price fails closed. The helper is not imported by any runtime endpoint,
and is not a substitute for authenticated server or database validation.

## Remaining integration work (not implemented or approved by this draft)

1. Inventory admin: nullable, nonnegative per-extra-portion sale price scoped
   to the tenant, branch and ingredient. Add authorized manager/owner edit and
   audit, preserve cost fields and stock amount. No bulk default/backfill.
   Existing seven actual records are not edited by this PR.
2. Product policy: explicit scoped opt-in for noodle-choice ingredient subset
   with first portion included; unrelated fixed recipe ingredients continue
   deducting normally. Do not globally reinterpret existing recipes, soup-only
   products, native modifiers or QR. Verify actual product list before enable.
3. POS-118 screen: display included/extra portions, each selected type, rate,
   totals and the primary choice. For mixed types explicitly identify the one
   included portion. Replace arbitrary manual +/- price in this opted-in
   flow with calculated price; keep current previous flow elsewhere.
4. Authenticated server: derive tenant/branch/device/role and product IDs from
   trusted session/device registration; use exact pilot scope; reject cross-
   tenant/branch/product references and raw price overrides. Read authoritative
   regular/special prices and eligible ingredient rates; validate portion
   bounds against real numeric column limits. Distinguish unconfigured rate
   from zero. Never use notes or display labels as pricing/stock inputs.
5. Atomic transaction: validate authoritative catalog/rates with concurrency-
   safe snapshots, persist structured choice and immutable sale-price and
   ingredient quantity snapshots. Debit selected choice ingredients once, plus
   any unrelated fixed recipe requirements. Make create/replace/append/void/
   retry/recovery idempotent and compute stock deltas from stored snapshots;
   preserve existing order item semantics, old carts and all non-pilot paths.
   Pricing/stock/kitchen commit must succeed or roll back together. Previously
   queued items preserve their rule and quantity snapshot; new items use the
   current rate. Do not silently reprice or replay historical orders.
6. Set up additive migration and rollback procedure only after explicit approval
   to apply. Prove RLS/authorization/transaction/concurrency correctness
   in isolated database; do not run a synthetic sale on live merchant stock.
7. Re-run package baseline, affected native clients and existing QR, POS,
   kitchen, stock, print, retry and edit regression tests, final CI, exact-head
   code/security review. Obtain explicit scoped merge/migration/deployment
   approval and verify production health; supervised physical POS-118 UAT
   before declaring fixed. Do not expose or roll out to other merchants.

This is **not** a production fix or approval to activate. The previous UI-only
kitchen-button changes remain separate. No schema migration, config update,
deployment, order, payment, stock movement, printer action or APK change is
performed by this draft.
