# RW P0.8 — production acceptance decision, 2026-12-03

Decision: NO-GO. Candidate verification is not release approval.

## Evidence at start of P0.8
- Base / production a73d463e2d84b548fbd0a2041401c595135d38bd, Vercel dpl_J7CPS2gBqTh4W16XiYLzYS4Y3h6S READY.
- PR #670 exact prior head a2907766043d9f52d7578f3c3221aa1751ea8dc1, 12 ahead, 0 behind base, draft/mergeable; no review. Optical #669 still draft 2808a34e53f17fa58a391e2c5d84e8f3c0531245, untouched.
- CI run 47131541407: disposable PostgreSQL job 144342274310 succeeded; logs explicitly show canonical RPC snapshot, concurrent stock/payment/replay, fiscal checkout, tender/evidence/split, document/tax register, cross-tenant warehouse and legacy dine-in tests passed. Typecheck/lint passed; verify was still running at inspection.
- Prior baseline audit: 218 manifest entries (overlap possible), zero drift; two new printing paths not covered by manifest. Do not approve or regenerate hashes without review/UAT.
- Diff from production contains 19 files at prior head; no new production migration, no shared sales/payment route, shared print template or production release-policy changes. No actual checkout, print or invoice is available from these candidates.

## Release matrix
| Gate | Evidence/status | Remaining requirement |
|---|---|---|
| P0.1–P0.6.1 price/stock/tender/VAT | Disposable PG passed prior head | Exact new SHA, reviewed live RPC and migration, authorized POS endpoint |
| P0.7 receipt | Pure adapter only | Immutable display identities captured at authorized commit; verified renderer and physical UAT |
| P0.7.1–P0.7.2 documents | Synthetic registry passed; queue plan/replay pure | Durable queue route/copy authorization, claim/ACK, approved tax issuance, rendering and correction |
| P0.8 regression | Prior PG passed; new concurrent tax-document test added | Exact-head complete CI, build, independent review |
| Print standard | Existing pinned blobs preserved | Two new source entries require approved scoped baseline coverage, UAT, no gate bypass |
| Tenant / branch / session / device | Candidate role and scope tests, existing API fence intact | Authenticated production integration and negative session/device cases |
| Transfer | Synthetic evidence only | Trusted provider confirmation, amount/recipient binding, callback/replay/expiry |
| Fiscal policy and GL | Fixture policy and fiscal invariants | Actual tenant/branch settings, reporting, GL and legal numbering, audit/void/credit-note |
| Environment | Existing two live refs barred for UAT; no new paid project authorized | Approved isolated test method without live customer writes, credentials, printer or email side effects |
| Hardware | NOT_RUN | Windows/Android/Web, 58/80/A4/A5, soak, timing, unknown spool, core/custom regression |
| Release | NO-GO | All applicable gates, independent review and explicit authorization before merge/deploy |

## New regression scope
Disposable PostgreSQL only: wholesale carton at 24 THB less 10% inclusive VAT, net 20.19 + VAT 1.41 = 21.60; cash 11.60, transfer 10, received 20, change 8.40. Three connections race first full issuance, same-kind replay and conflicting abbreviated issuance; verify lock wait, one invoice, two payment rows, one evidence use, one deduction of six and six remaining, optional SKU absent. No production data. Expected results until exact-head CI completes.

## Next implementation milestone
P0.8.1 production integration design and review: map live canonical schemas/role and session/device gates, define reviewed additive migration and default-off scoped activation, preserve existing order/payment invariant and avoid direct fallback. No runtime change until reviewed, no live fixture, no production flags, no new project. Separately resolve provider and document/queue integration and authorized UAT. Keep original production checkpoint and #669 unchanged. If any release gate fails, stop; rollback deployment only after authorization, never reverse customer transactions.
