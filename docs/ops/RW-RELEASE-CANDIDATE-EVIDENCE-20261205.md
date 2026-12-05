# RW release candidate evidence & controlled rehearsal — 2026-12-05 ICT

**Decision: NO-GO for Production.** Green integrated baseline is not sign-off for production activation. Preserve the original stable package baseline and the new checkpoint. Do not merge, deploy, apply migrations, modify tenant routing, or enable checkout from this record.

## Verified baseline

- Exact HEAD `c78b2dfb21712a59645d8faef82f67cbae7719c6`: all five workflows successful. Main CI [47477866997](https://github.com/sstdevelopaminno/CpIPOS/actions/runs/47477866997), both PostgreSQL job 145541593867 and application verify job 145541594214 succeeded.
- Immutable reference SHA is authoritative; recovery branch `checkpoint/rw-integrated-green-c78b2df-20261205` was created from it.
- Log markers: purchase/AP/transfer GL/weighted cost/native cash/stock conservation; executive daily analytics; VAT writer; promotion cash; input VAT; fiscal approval atomic rollback and three-connection single consumption.
- New private fiscal reconciliation fixture checks original quote, issued synthetic invoice, immutable sale/refund ledger, independently consumed approval, original document link, exact five GL journal lines and period-based signed totals. It is not an API and is not granted to service_role or browser roles. Test expected 3,150 net + 221 VAT = 3,371 satang, 1,200 COGS and 1,950 gross profit, then zero net/VAT/COGS after full same-day reversal. Does not imply physical cash returned or legal credit note issued. Verify new exact-HEAD CI and logs independently of green baseline.

## Read-only Primary audit (2026-12-05)

- Production main: `a73d463e2d84b548fbd0a2041401c595135d38bd`.
- CpiPOS-001 ACTIVE_HEALTHY, PostgreSQL 17, 391 applied migrations; latest `20261203024550_optical_rpc_identity_guard_20261203`.
- PR comparison at `2e1aad41976a00c237ede84e4b3d73fec996b712`: 201 changed files from main; two added tracked migrations:
  1. `20261203160836_rw_checkout_foundation_dormant.sql`
  2. `20261203162532_rw_checkout_cash_rpc_dormant.sql`
- Both versions absent in Primary migration history. Checkout release/quotes, durable cash intents, fiscal issuance, AR projection and warehouse count relations absent; new native cash/executive/cash intent RPCs absent. Existing `rw_live_readiness_v1` service executable, not authenticated executable.
- Comparison includes changes to `stable-baseline-print-critical.json` and `stable-baseline-shared.json` inherited from earlier work. Exact baseline passed, but that is not owner approval for those modifications. Obtain scoped review; do not refresh fingerprints to clear new failures.
- Accessible projects are Primary and Communications, neither is approved disposable Staging. No project provisioned or paid resource created. Full migration-history diff, production-equivalent schema replay, backup/restore and load/soak tests NOT executed. Candidate files in docs are not tracked deployment migrations. Do not infer the remainder of the business schema can be installed by the two dormant migrations.
- The old `app.approve_paid_subscription` is still executable by service_role but its body raises `legacy_paid_activation_disabled_use_settlement`. Actual settlement locks payment request then tenant; existing two-connection test covers tenant lock prefix in both orders. It is not full settlement-versus-new-checkout proof. Review PR #670 before activation.

## Inherited review disposition (not thread closure)

Nine threads in PR #670 remained unresolved at inspection. Current code contains exact numeric fiscal conversion, current accountant vs historical cashier binding, receipt candidate entries in print manifest, bounded checkout/status requests, stable original receipt route/copy identity independent of printer assignment, Primary data-home check, optional Suspense panel and bounded live quote requests. These are implementation observations, not independent reviewer acceptance or physical evidence. Last lock-order issue is mitigated by disabled legacy activation and synthetic lock-prefix test; still require full current settlement/checkout concurrency with production-equivalent schema. Preserve existing review comments; no automatic resolution or merge.

## Production-equivalent rehearsal procedure (all unexecuted here)

1. Obtain an explicitly authorized isolated schema-only staging project or local disposable Supabase stack; never use Communications as a surrogate. Confirm project ID, CLI version, migration provenance and checksum against Primary metadata. Capture exact remote/local migration inventory; review every divergent version, no automatic migration repair. Use only synthetic/anonymized seed data.
2. Verify backup retention and perform an isolated restore; record actual restore time and integrity counts. Rehearse dormant payload install with all checkout/payment/document/print flags disabled. Verify empty release registry, constraints, RLS, browser/service grants and exact functions. Rehearse rollback on disposable database; do not drop live transaction records.
3. Generate/review new production migrations via supported CLI for each approved candidate, not arbitrary copying of docs SQL. Rehearse dependency order and run full tests against restored production-equivalent schema, including existing Core/Optical/Recycling packages. Record schema diff, exact HEAD, timings and rollback policy.
4. Reconcile one complete sale/credit/refund/AP/transfer/stock dataset with canonical order and payment identities, GL, VAT, inventory, and signed financial totals. Resolve report source overlap, refund event dates, credit-note legality, payment evidence and rounding. Run two-client sale/receipt and actual subscription settlement race plus mixed branch/tenant load. Full combined accounting not yet certified.
5. Only after all above and physical evidence, get independent finance and owner approval, exact release migration list and controlled single-branch enrollment. No Vercel preview. Check exact main and existing deployment before any authorized production change. Monitor latency, queue depth, error rate, reconciliation and stock variance; stop on any mismatch. Preserve paid orders, ledger and receipt identities during rollback.

References: https://supabase.com/docs/guides/deployment/database-migrations ; https://supabase.com/docs/guides/deployment/managing-environments . The current changelog Markdown endpoint was inaccessible; no CLI command or deployment action executed.

## Physical UAT evidence form (all NOT RUN)

Record exact commit, application version/build, synthetic tenant/branch, device model/OS, printer width/model, operator, reviewer, time, request/order/journal IDs and redacted screenshot or spool ACK; no passwords or customer PII.

| ID | Test | Acceptance criterion | Evidence status |
|---|---|---|---|
| P01 | Web/PWA login, branch, shift, scan SKU, piece/pack/carton | Correct entitlement and price tiers, no cross-branch stock | NOT RUN |
| P02 | Android tablet and Windows app parity | Same authoritative order/total/stock; no separate business-rule engine | NOT RUN |
| P03 | Mobile native scope and version | Correct supported actions; unsupported paths fail closed | NOT RUN |
| P04 | Cash tender / interrupted response / reconnect | Single order/payment/deduction; same-request recovery, no unknown auto retry | NOT RUN |
| P05 | Transfer evidence / VAT / full refund | Independent approval, original fiscal snapshot, one compensation; evidence not assumed | NOT RUN |
| P06 | 58/80mm receipt, A4/A5 document | Thai text, totals, VAT, number, margins, actual physical paper | NOT RUN |
| P07 | Printer off, spool unknown, reprint | UI responsive; no automatic duplicate original, explicit copy and operator review | NOT RUN |
| P08 | PR/PO/GR/transfer/count | Partial receipt, exact quantity/cost, separate approval, no duplicate movement | NOT RUN |
| P09 | AR/AP and dashboard | Partial payments, dated aging, reconciled totals, missing source not zero | NOT RUN |
| P10 | Other modes and package entitlements | No behavior change to Core, Optical, Recycling; no new write permission | NOT RUN |
| P11 | Concurrent cash/settlement / mixed load | No deadlocks or duplicates; record p50/p95/p99, timeouts and reconciliation | NOT RUN |

Sign-off remains blank until actual evidence and exact-head results exist. If a test fails, stop activation, retain the evidence and fix on a development branch; rerun affected and full release gates.
