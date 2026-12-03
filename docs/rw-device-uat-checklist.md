# CUSTOM RW — Device acceptance, shared CpiPOS-001
No new Supabase project. Do not seed real store records or run disposable SQL on production.
Record exact Vercel deployment SHA, tenant/branch, device model/OS/app version, operator, date, result and evidence (redact customer/credentials). First verify dedicated approved test tenant or explicitly authorized real transaction; test device-only operations without business data where possible.
| Check | Expected evidence | Status |
|---|---|---|
| Login / shift / device | Correct tenant branch and role; no cross-tenant access | NOT_RUN |
| Barcode scanner USB/HID | Scan real catalog SKU; existing sales UI stays unchanged; no sale needed | NOT_RUN |
| Android / Windows / PWA | Layout responsive; no horizontal overflow; payment sequence unchanged | NOT_RUN |
| Printer 58/80 | Test-print job scoped to device; heartbeat and physical receipt confirmed | NOT_RUN |
| Cash drawer | Authorized test-open only, no payment inserted; physical confirmation | NOT_RUN |
| Label printer | Sample label and correct barcode scan-back | NOT_RUN |
| Customer display | Test cart visible; no real checkout | NOT_RUN |
| PO / GR | Approved source, evidence ref, exactly-once receipt and ledger, no GL claims | NOT_RUN |
| Transfer | Draft / approval / dispatch / receipt; exact value reconciliation; only after release | BLOCKED |
| Checkout / AR / VAT / GL | Canonical flow, real authorization and reconciled payments; only after release | BLOCKED |
Current PR remains draft. All entries are pending physical/authenticated UAT. Never infer hardware success from CI.

Release blocker: production manual adjustment approval trigger discovered. Dedicated transfer-receipt movement compatibility must pass new CI and consumer review; no dispatch or branch receipt in production until then. Existing device-only checks remain separate from actual sales and stock transactions.

## P0.7.2 print release evidence matrix — 2026-12-03
Applies to RW only; legacy Core, Optical and Recycling regression independently required. All statuses below are NOT_RUN unless recorded with exact SHA and evidence. No synthetic sale, payment, invoice or job on production. No new Supabase project requested.
| Case | Required acceptance evidence | Status |
|---|---|---|
| Windows native warm 58/80 | Exact device, driver, calibration and legible paper; >=30 controlled prints per applicable combination | NOT_RUN |
| Android Bluetooth/USB/LAN | Supported transport, device scope, Thai text, no clipping, no duplicate jobs | NOT_RUN |
| Web/PWA | Authorized fallback, no modal hang, A4/A5 print/PDF pagination | NOT_RUN |
| RW VAT inclusive/exclusive/disabled | Snapshot, cash/transfer/split, units, discount, VAT and change match paper | NOT_RUN |
| Tax abbreviated/full | Verified registration, legal numbering, seller/buyer identity, immutable original and authorized copy; actual render still blocked | BLOCKED |
| Queue original retry | One durable job per authorized route/copy, exact content; concurrent claim winner | BLOCKED |
| Reprint | Permission/PIN policy, audit, explicit request, original invoice/order identity; repeat same request deduplicated | BLOCKED |
| Offline/paper out/unknown spool | No auto replay, operator inspection and explicit authorized recovery | NOT_RUN |
| Reconnect/cold/soak | No idle cadence change; 30–60 min isolated soak, no cross-tenant jobs or indefinite spinner | NOT_RUN |
| Core, Optical, Recycling | Existing routing, payment notice, drawer, kitchen, specialist receipts and reports unchanged | NOT_RUN |
Performance targets from PRINT-STANDARD-CHANGE-CONTROL: interaction p95 <=100ms; active claim p95 <=500ms; physical paper start <=2s where supported; warm verified Windows target p95 <=1s. Record n, p50/p95/max, failure/timeout/duplicate counts, queue depth, click-to-commit/commit-to-enqueue/enqueue-to-claim/claim-to-ACK and actual paper start separately. ACK is not proof of paper. These are targets, not measurements. Missing evidence, incorrect totals, unknown spool or cross-scope route blocks release. Rollback via verified previous deployment only if authorized; never revert sales/stock data.

## P0.8.8 execution record template
All physical cases NOT_RUN; integration-dependent cases BLOCKED. No device or isolated deployment access established. For each actual run fill: case ID | exact SHA/deployment | test scope | operator/date | device/model/OS/driver/transport | paper/printable width/offset | sample n | p50/p95/max | failures/duplicates | expected vs observed | redacted evidence reference | PASS/FAIL/NOT_RUN. A missing field cannot be treated as PASS. Record actual receipt output separately from ACK and do not test with live customer transactions. See docs/rw-p0-independent-review-uat-20261203.md for release blockers.

## P0.9.6 acceptance handoff
No physical run yet; use authorized isolated test environment with exact SHA, actual driver and transport, 58/80 and A4/A5, barcode/drawer/display, failure recovery, 30-print samples, 30–60 minute soak. Separate receipt/ACK from paper evidence; record actual measurements and CORE/OPTICAL/RECYCLING regression. Do not use production customer data or simulate sales on production. No new paid Supabase project. Existing isolated environment availability and authorized operator still required.
