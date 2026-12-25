# POS-118 shift features — isolated draft, HOLD
Checkpoint: main and production #861 at 877c969c6bb0ac810bc335f29542e2000006b47a.
Recovered branch checkpoint: 7573e0df14e8a8c96d113cfd1cf7441f5689ca81. Scope: Hua POS-118 only.

## Category close slip candidate
- Read-only live schema confirms `products.category`, `order_items.metadata`, `shifts.device_code`; no dedicated category snapshot column or shift-expense ledger was found.
- Read-only grouped sample confirmed nine active menu categories and cancelled order lines held with quantity/line_total zero and metadata bill_line_state=cancelled. No customer rows changed.
- Candidate reuses the existing completed-order cutoff and paged report reads, but only for the trusted enrolled POS-118 device's closed shift. Other stores continue the existing item-level renderer. Keep physical printer routes, idempotency keys, queues, money reconciliation and opening slips unchanged.
- The four noodle/soup categories use bowls. Other categories show quantity, not bowls. Category amounts are line amounts before order discounts. Catalog labels are escaped for HTML and stripped of printer control characters.
- Legacy lines currently use the catalog category at report time with an explicit note. Historical reprints may differ after category edits; stable sale-time category capture and immutable finalized close snapshots are a separate required integration.
- Owner-requested scope: category rather than product-level close slip; only the routed-print-service source blob is changed in the shared and print-critical fingerprints. Existing baseline provenance remains unchanged.
- No Preview. No merge or Production release until full CI, independent code review, exact tenant/branch regression and controlled physical UAT. Revert candidate code to old production behavior if needed; no database state change in this change.

## Still pending
- Shift expense ledger: exact scope active shift row lock + idempotency key, server authorization and audit; void while open only; closed rows immutable; both normal/midnight close must atomically finalize deducted expected cash; no alterations to sales or transfer.
- Receipt auto/manual mode: persistent server-authorized setting with automatic as legacy default; gate only automatic sale receipt enqueue, not payment, kitchen, drawer or manual reprint.
- PR #862 midnight shift / #863 kitchen queue / #864 stale table bill remain separate release-gated drafts.
- QA66 physical Bluetooth, drawer and receipt latency measurement, mixed-scope and native regression are not certified by this code.
