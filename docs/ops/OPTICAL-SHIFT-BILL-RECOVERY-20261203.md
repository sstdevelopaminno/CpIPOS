# Optical shift blocked by queued sales — safe recovery, 2026-12-03

## Root cause (read-only production inspection)

- One Optical daily shift remained open past its configured Asia/Vientiane midnight cutoff.
- One queued Optical ready-stock sale was still linked to that shift with a substantial LAK amount.
- Payments for that sale were not recorded in the standard `payments` table, but that alone cannot prove the operator never received money.
- The Optical shift close API correctly blocks while any nonterminal sales exist. Do **not** force-close a live shift, reinterpret a queued order as paid, or delete a bill via service-role SQL.
- The shift-close popup previously only dismissed itself for five minutes; it did **not** navigate to the pending order. The normal history view defaults to today's date and could hide a bill from previous days. Basic Optical history is intentionally read-only.

## Narrow UX recovery

1. From the expired shift reminder (or the open/close shift menu if close fails), navigate to `/preview/pos/sales-list` with validated exact shift/order UUIDs. Never use the printed bill number alone because bill numbers are not globally unique across tenants.
2. In the full sales-list package, include order ID search and remove date filtering for recovery navigation. Existing package permissions, PIN checks and reporting feature gates stay intact.
3. In basic Optical history, show a **single exact matched queued/unpaid bill** during explicit shift-recovery navigation. Only the existing manager-PIN-approved `POST /api/pos/orders/{orderId}/cancel` can cancel it; its locked DB transaction checks tenant/branch/queued status/approval and restores stock atomically. No new financial permissions or generic report editing are added. If actual funds were received, do not cancel: reconcile payment with management instead.
4. Show a return-to-shift link and reconcile the closing cash amount before closing. The existing open API rejects any new day while the old Optical shift has not closed.
5. Allow a five-minute browser-only reminder grace to navigate and review. It is **not** a server authorization bypass, shift extension, or automatic cancellation.

## Release guardrails

- No Production customer records, payments, approvals, order statuses or shift statuses were changed by this fix.
- No SQL schema migrations; use existing audited cancellation and shift workflows.
- CI: TypeScript, lint, unit+integration contracts, stable-baseline and production build; review and merge on production `main` only.
- Authenticated Optical UAT still required: inspect an old queued sale; manager PIN cancel only an intentionally unused test sale; reopen popup and verify close with counted cash; open next daily shift; confirm stock/receipt/shift numbers, Thai/Lao translations and denial to unauthorized users. Do **not** cancel the real customer bill as a test.
- Production acceptance cannot be claimed from a READY deployment alone. Record exceptions if end-to-end login/UAT is not possible.

## Print-critical protected path change record (reviewed after candidate build)
- Changed only `apps/backoffice-web/src/components/pos/pos-shift-cycle-guard-core.tsx` (exact-bill navigation and bounded client reminder state) and `apps/backoffice-web/src/components/pos/pos-shift-history-module.tsx` (display an existing close API's pending-order recovery link). Neither change modifies print job creation, queue handling, spool/ACK behavior, printing transports, currency arithmetic, original receipts or receipt templates.
- Affected modes: Optical daily shift and shared POS shift menu; the reviewed patches touch only the blocking dialog / close-failure link. All packages retain existing authorization/printing behavior. Since these files sit inside a shared print-critical manifest, inspect Windows, Android, Optical and general Core shift-report print paths for regressions.
- Targeted static contract tests cover precise UUID routing, Open/Close API fail-closed guarantees, transactional PIN cancellation and reminder grace. Build and typecheck succeeded on the candidate preview; full external CI or physical UAT must not be claimed without its result. An independently-run release-test result should accompany the final promotion.
- Updated **only these two** per-file blob fingerprints in `docs/ops/stable-baseline-print-critical.json`, after reviewing the exact diff. Left the manifest's baseline commit and all other 136 protected path fingerprints intact. Never auto-approve future printing source drift.
- Rollback plan: retain last verified Production Vercel deployment and its commit. On a confirmed UI or printing regression, promote the previous known-good Deployment; do not delete customer orders or reverse payments to roll back UI code. Manager must handle any real customer pending bill through the authorized workflow.
