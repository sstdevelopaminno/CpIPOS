# POS-118 ingredient pricing — stage 2 draft

Owner-confirmed: per-ingredient selling price for extra noodle portions;
first portion included; exactly 1 gram per portion as currently configured;
only selected ingredient deductions in future; no retrospective stock changes.
10 THB is only an example, not a default. Exact eight noodle products and
seven ingredient IDs were verified read-only from the current scoped recipes.
Do not opt in soup-only products (which currently share recipe rows), other
stores, branches, devices, native modifiers, takeaway/QR paths by implication.

## Source additions

- New exact-scope rate policy and strict, typed request parsing.
- Stock page mounts a manager/owner rate panel only for the authenticated
  current pilot branch and explicit server flag
  POS118_INGREDIENT_RATE_ADMIN_ENABLED=true. No extra requests otherwise.
  Rate edits are separate from existing stock/cost edit action.
- Separate authenticated rate GET/POST API: current membership verification,
  explicit stock feature, same-origin JSON for writes, no client-provided
  actor or tenant/branch. Save RPC uses optimistic revisions and audit.
- Read-only quote POST requires explicit POS118_INGREDIENT_QUOTE_ENABLED=true,
  current session, sales permission, exact registered POS-118 device, active
  device and shift, current role membership and exact product/ingredient IDs.
  Rejects unconfigured paid extra, forged amount, duplicate ingredient,
  out-of-scope actor and recipe drift. Quotes regular/special price from DB,
  returns per-portion selected grams and immutable quote values.
- SQL candidate is deliberately in docs/ops, NOT supabase/migrations.
  It creates a dedicated scoped rate table and append-only audit history,
  service-role-only RPCs with security invoker, RLS, explicit grants,
  no initial configuration. It does not mutate order/stock/cost/recipe rows.
  FK restricts deletion of a configured ingredient until decommission plan.
- Dedicated isolated PostgreSQL fixture workflow; no production credentials
  and no real merchant items/bills. The only IDs from production are the
  narrow pilot allowlist used as synthetic identifiers in isolation.

Rate admin and quote flags must remain OFF in all live environments until
approved. Neither an admin save nor quote constitutes order authorization.
The quote RPC locks the verified catalog and currently configured rate rows
for the duration of its own transaction. If called as a standalone API those
locks end before a sale; the quote must be recomputed in the write transaction.
No runtime integration into existing sales, checkout, payment, QR, kitchen
or stock movement yet. No existing price guard is disabled or relaxed.

## Remaining atomic write gates (required before rollout)

Read-only live inspection identified:
- app.create_pos_order_tx persists only native_selection today, and its
  recipe stock CTE deducts every linked base recipe.
- app.replace_queued_dine_in_order_tx currently requires all-native snapshots
  when a native line is already present and reconciles stock only for orders
  with native-selection metadata.
- app.current_order_ingredient_requirements sums all recipe rows, including
  unchosen noodle IDs; native modifier deltas are a separate mechanism.
- app.enforce_non_delivery_catalog_unit_price is a BEFORE order_items trigger
  allowing regular/special or validated native modifiers. It rejects manual
  extras. Keep this enforcement and all other scopes intact.

Next implementation must use a separate scoped structured snapshot, not
arbitrary notes or the native modifier field, recompute a DB-authoritative
quote within the actual order write using the authenticated session and
appropriate serialization/locking (including deterministic inventory locks
before upgrading any quote row locks). Snapshot ingredient rate revision,
count, grams and unit price, with a stable line identity. Adjust required
recipe quantities ONLY for the opted-in selected-portion line: exclude its
seven noodle-choice recipe rows, add selected count times recipe quantity,
retain other fixed recipe components. Never reinterpret legacy line history.
Compare old/new requirements from snapshots for edits/voids and preserve
previous line prices. Avoid double deduction on ambiguous retries; ensure
all order/stock/kitchen transitions are atomic. Need scope-aware price trigger,
create/replace/append/cancel paths, kitchen payload, and client lifecycle
(including draft/offline, table switching, mixed legacy/new lines).
Existing unscoped legacy endpoints must reject the new metadata; direct
client claims cannot authorize a price or movement.

Before migration: use CLI migration generation and provenance checks in a
full source checkout, isolated PostgreSQL fixture + canonical transaction
tests, full CI, Code/Security Review, package/platform regressions, rollback,
owner-approved device-only activation and physical UAT. No schema change
until owner's explicit migration approval. No production preview/deploy.
