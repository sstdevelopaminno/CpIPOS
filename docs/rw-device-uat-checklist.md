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
