# Subscription business dates — separate release gate (2026-12-04 ICT)

**NO-GO. Review only.** Do not merge #670, deploy, apply a migration, enable RW, issue fiscal documents, or alter customer records on this evidence alone.
Production main: a73d463e2d84b548fbd0a2041401c595135d38bd. RW green baseline: c95324e29be6a6d45cf1fd4cd4502bebf1937a9c, CI #4568 (four workflows passed). Candidate commits 603bd4424d0b38054b727604715d902ce63a5192 and 5b4eb24866d228681c237f6368eed34d35041b96 require new exact-HEAD CI.

## Forward-only migration candidate

See `docs/sql/release/subscription-settlement-bangkok-date-candidate.sql`. Not in supabase/migrations; disposable database name, marker and network guard remain mandatory. Candidate changes exactly eight business-date casts in the captured function. Read-only source md5 f21d2c42c9f9965838d138763ea98008; expected replacement md5 00042b96b75b1968f6f5bffd9663d80a. Owner postgres; SECURITY DEFINER; search_path pg_catalog, public, app; exact production EXECUTE ACL postgres and service_role only. CI simulates service_role grant within clone transaction, verifies definition/ACL and rolls back. No permission change is part of proposed production correction.

After independent review, generate a separately scoped migration on current main using the repository CLI workflow; never copy the disposable guard into production or remove it from this fixture. Re-fetch live catalog and migration history, require exact reviewed source and expected ACL/config, verify patched fingerprint, preserve grants/owner and enforce bounded lock/statement timeouts in the approved migration transaction. Capture original function DDL and secure rollback plan before authorization. No direct customer data changes, no feature activation. Do not deploy Web for a SQL-only change absent runtime need. Rollback requires separate authorization and source drift check; restoring code never reverses completed financial records.

## Historical reconciliation — read-only screening

Production aggregate, 2026-12-04: 5 settlements, 0 missing cycles, 0 missing receipts, 2 receipts annotated, 3 unannotated cycle mismatches (both settlement dates one day earlier), 0 receipt/settlement date mismatch, 0 receipt/settlement amount mismatch. Prior audit found 5 total cycle mismatches and 4 expiry-business-date mismatches. Results are screening evidence, not determination of fault or customer loss. No identifiers or customer rows exported. Do not combine historical repair and forward fix.

Reproducible aggregate query for authorized read-only operator:

```sql
select count(*) as settlement_count,
 count(*) filter(where c.id is null) as missing_cycle,
 count(*) filter(where r.id is null) as missing_receipt,
 count(*) filter(where a.receipt_id is not null) as annotated_receipts,
 count(*) filter(where c.id is not null and
 (s.period_start is distinct from c.period_start or s.period_end is distinct from c.period_end)
 and a.receipt_id is null) as unannotated_cycle_mismatch,
 count(*) filter(where s.period_start=c.period_start-1 and s.period_end=c.period_end-1
 and a.receipt_id is null) as unannotated_both_one_day_earlier,
 count(*) filter(where r.id is not null and r.amount is distinct from s.amount_received) as receipt_amount_mismatch
from public.tenant_subscription_settlements s
left join public.tenant_billing_cycles c on c.id=s.billing_cycle_id and c.tenant_id=s.tenant_id
left join public.tenant_subscription_receipts r on r.settlement_id=s.id and r.tenant_id=s.tenant_id
left join public.tenant_subscription_receipt_annotations a on a.receipt_id=r.id and a.tenant_id=s.tenant_id;
```

Finance owner and IT must examine each of the three unannotated cases in a restricted authorized workflow: original request/contract and billing cycle, bank amount and reference, issued receipt snapshot, expiry in Asia/Bangkok, approved correction/audit history. Confirm intended service dates; distinguish UTC projection from legitimate admin changes. Keep the two existing annotations intact pending verification. If a discrepancy is confirmed, propose a scoped, audited annotation with original/corrected periods, reason and independent approval, using the existing authorized annotation workflow where appropriate. Do not rewrite immutable receipt or settlement snapshots, bank references, amount, invoice numbering or historical contract records. No automatic backfill. No customer notice until approved case-specific reconciliation.

## Independent review and cross-package UAT

Nine unresolved review threads at previous green HEAD (7 outdated, 2 current). Current print blobs matched manifest; physical approval still pending. Settlement lock-order regression passed on synthetic explicit-cycle fixture; concurrent admin correction/rejection and full production schema remain open. Review all threads at new exact HEAD; do not resolve merely because source changed. Separate approval for subscription fix and RW activation.

| Scope | Acceptance evidence required | Status |
|---|---|---|
| STARTER / GROWTH / BUSINESS | Actual entitled modes; monthly/yearly and first activation; UTC/Bangkok, leap day/month-end, explicit/canonical due, renewal and payment rejection | Pending full schema clone |
| CUSTOM | RW/Optical/Recycling unchanged entitlements; promo boundary, base price, quota, receipt/settlement idempotency | Partial synthetic pass at c95324e |
| RW | Fresh cash and replay, cross-tenant/branch isolation, cancellation/refund/stock and accounting reconciliation | Partial synthetic pass |
| Fiscal | Positive VAT sale/refund evidence, exact source linkage, accountant authorization, issuer verification, credit-note numbering/issuance workflow, original and copy identity; keep empty fence and ACL deny until separate approval | Dormant baseline only |
| Web/Windows/Android/Mobile | Authorized modes, device/session/shift gates, printer 58/80 and supported A4/A5, physical paper, unknown spool, no duplicate originals, reconnect | Pending controlled UAT |
| Load/soak | Multiple tenants and branches; bounded locks, p95/p99, transaction/print queue metrics; no live load tests | Pending |

For full production parity, use an approved isolated schema-only clone and synthetic records; capture exact constraints, triggers, ACL, due-state implementation and lock dependencies. Test both session timezones and package paths, failure rollback, no duplicated billing/stock/payment/print. Production candidate tables and RW cash RPC absent at audit. Never remove fiscal empty fence for routine validation. Independent reviewer sign-off, exact CI, migration preflight, scoped UAT and explicit owner authorization are required before a controlled release. Vercel production remained READY at a73d463; no preview or deploy.
