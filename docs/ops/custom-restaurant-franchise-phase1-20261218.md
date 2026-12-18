# CUSTOM Restaurant & Franchise: phase 1 (source candidate)

Scope: current CpiPOS web app, existing domain/IT admin/Primary database, unchanged contracts and packages. No separate project, database, domain, APK or kitchen feature. Pilot HUA Ram 118 branch 002 only after approval. No live configuration changes in this PR.

## Entitlement and UI
- Existing authenticated POS feature response reads branch and tenant overrides in bulk. New capability `custom_restaurant_franchise` is not included in any package; requires explicit tenant/branch override, eligible CUSTOM restaurant mode (takeaway + dine-in exclusively), active contract and active catalog entry. Branch decisions override tenant decisions. Missing/duplicate grant is off; standard packages and test/global unlock paths do not grant it.
- Only explicitly opted-in branches show immediate provisional checkout items while the existing tax/order request finishes. The provisional amount is hidden and cannot be paid. Final review and settlement stay unchanged. Existing POS-118 ingredient order remains preserved; other authorized branches can reorder linked ingredients locally, scoped to tenant/branch; not cloud-synchronized.
- Candidate integer-satang pricing rule has tests, but is not wired into existing orders. Do not activate automatic additional-portion pricing until server config, authorization and stock snapshots are in place.

## Catalog and enablement (separate approval, not executed by this PR)
The IT features console can use the existing catalog and tenant/branch feature subscription records. An administrator must first approve catalog registration (no price or billing assumption; commercial defaults to be separately confirmed), then explicitly grant the feature to the pilot branch, after production and review gates. Do not grant tenant-wide until franchise cross-branch tests pass. Do not provision a new database. Verify the external IT console supports the catalog entry before activation; if not, update IT separately.

## Next development gates
1. Additive per-ingredient extra portion sale price, menu eligibility, optional image, ordering; authorize management writes on branch; reuse storage with signed/authorized access. Never infer sale surcharge from inventory cost. Server recomputes normal/special base + linked extras in one authoritative order transaction, preserving stock/discount/tax/report/receipt and payment. Price rule examples 50/60 + configured 5 are synthetic, not customer price changes.
2. Separate dine-in cart persistence from kitchen dispatch. Preserve durable draft concurrency, table lock and multi-counter conflict behavior. Measure add/remove/increment latency (target visible feedback <=500 ms; measure p95). Existing auto-send must not simply be disabled before safe persistence exists.
3. Explicit cart action "ยืนยันและพิมพ์ใบสั่งอาหาร", dine-in and takeaway, no kitchen subscription or KDS. Use existing print queue/agent; transactional confirmed-order revision ledger and idempotency key. Only additions after previous confirmation; explicit change/cancel notices, visible queue/error status and explicit reprint with label. No automatic replay of an uncertain physical print. Payment, receipts, drawer and shift slips stay independent.
4. Test mixed tenants/branches, rapid repeated edits, two terminals, offline/recovery, Thai print/cut, receipt/drawer and exact cash. CI/typecheck/lint/review, exact commit production verification, measured physical POS-118 test by owner, then authorize additional branches. Do not publish QA APK or change printer calibration here.

This is a foundation, not go-live certification. No migrations, live data, prices, grant, payment or print queue modifications are performed.
