# POS-118 manual bank transfer — review-only candidate

Owner selected cashier verification of actual received funds, no provider
integration. PRIMARY read-only metadata confirms actual payment_method enum
cash / bank_transfer, payments.status defaults to paid, text reference_no,
and zero active branch/tenant-wide provider settings at this snapshot.

Dedicated RPC requires exact authenticated current cashier session and
shift, confirmed direct-food order, expected and actual received satang equal
authoritative saved total, explicit cashier confirmation, and bank transaction
reference (normalized upper-case without spaces/hyphens, 4–100 alphanumerics).
No provider API, OCR, fabricated payment, screenshot-only proof or override.
If reference/amount cannot be verified, stop and reconcile manually.

Immutable unique reference ledger scopes HUA 002 only and serializes new
candidate confirmations with the existing branch lock. Also checks existing
branch legacy transfer references before settling (legacy flow unchanged, not
a global uniqueness constraint on legacy rows). Active provider settings,
any provider intent or existing verification on the bill require reconciliation.
An exact replay returns the saved receipt, never a second payment. Cash-refund
receipt remains cash-only. Dedicated transfer receipt has zero cash received
and change, and whole-shift close includes the transfer only in transfer sales,
not drawer cash. Direct food job survives tender.

The existing uninstalled candidate permit gains an explicit transfer action,
reference constraint and exact payment/financial/table transition checks.
No shared application behavior, live DB or config changed. PG17 disposable
fixture tests invalid/duplicate ref, mismatched funds, no food confirmation,
active provider, intent, verification, unauthorized/legacy bypass, replay,
cash/transfer isolation and exact close persistence. Actual verified transfer
UAT, payment/reference query plans on real schema, dedicated gated API/cashier
UI, cancel/recovery UI, non-cash refund handling, independent review & exact
head CI, full schema rehearsal, controlled migration and POS-118 physical UAT
are still pending. Prior cancel candidate PG17 passed and Codex reviewed; one
unrelated native refund-auth logout-first job failed to start local Supabase,
not a POS-118 SQL assertion. Fresh exact-head auth checks required.
