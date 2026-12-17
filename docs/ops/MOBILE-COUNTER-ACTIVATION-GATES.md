# Mobile Counter — activation gates (2026-12-17 ICT)

Scope: separate mobile sales counter for the approved SUPHALAK 001 pilot, not a global RW release.

## Verified before this change

- PR #749 head `682672d8586a7ae664fa2c46c6fbdbda129d0a66`: CI run 50008200554 and isolated Auth run 50008200539 completed successfully.
- Read-only inspection of Primary CpiPOS-001 on 2026-12-17: `rw_live_branch_release`, shifts, sessions, lifecycle and finance journal tables exist. The RW checkout foundation/release/quote/tender tables, cash intent and paid-ack audit tables and canonical cash RPCs do not exist. Do not apply a branch-exclusive fence to the pilot branch while the main ordinary counter is trading.
- Vercel team inventory showed `cp-ipos-web` and the company website project; no dedicated mobile-counter project. Do not attach a mobile hostname or set mobile-only environment variables on the main project.

## This source change

- POST-only mobile transaction adapter accepts checkout, status, pending, acknowledgement, and financial close under the existing mobile pilot session/shift guard. Scope is server-derived; stale shift header is checked; exact monetary evidence is validated. No automatic retry, no legacy fallback and no client-provided IDs for scope.
- The source lock returns false independent of environment configuration. UI remains read-only. Public close RPC signature is rehearsed only in the disposable clone, with all client/service EXECUTE privileges revoked.
- A future client must persist the immutable intent before dispatch, reconcile unknown responses, discover pending intents after reload, and clear only after exact paid acknowledgement. A closed-shift response lost in transit requires authoritative receipt/session recovery, not resubmission. Transfer, VAT, refunds, deposits, cash adjustments and GL postings are not in the current cash-only candidate.

## Ordered rollout gates

1. Reconcile migration history and inspect exact production function definitions, RLS/ACL and all canonical order/stock/payment consumers. Create separately reviewed, dormant source migrations with Supabase CLI; test the real deployed-schema clone including shared-counter fence, close receipt and activation rollback. Never apply the fixture files to production.
2. Install dormant foundation and narrowly scoped RPCs only after reviewed CI, explicit authorized release window, backup/rollback readiness and live baseline. Keep flags off. Verify ACL, scoped service access, no direct mobile legacy bypass and main ordinary checkout still functioning.
3. Complete client-side durable intent recovery, explicit money received/change and close receipt; connect the reviewed API and test origin, permissions and scope. No release by environment variable alone.
4. Provision an isolated Vercel production project with approved existing-domain subdomain (proposed `mobile-pos.cuttingpointinnovation.com`, not assigned). Configure host-only secure cookies and the dedicated origin/allowlist; preserve main domain and DNS records. No preview deployments or added paid plan without approval. Initially all mobile write flags remain off. Verify DNS/TLS and denied cross-origin access.
5. Final CI, independent code review, merge only when production guards are satisfied. Controlled activation: single approved tenant/branch/device; review current login scope is one device per deployment, so the multi-device database rehearsal is not yet proof of concurrent mobile-browser entitlement. Confirm real account/device mapping without logging credentials or exposing IDs in the client; extend enrollment model only with explicit scope review.
6. Customer UAT at 001: compare main and mobile receipts, retail/wholesale values, sale and retry, exact inventory/cost, cash change, shift close, and no foreign-branch access. Check latency, failure recovery and main sales; disable mobile-only writes on any discrepancy. Do not undo committed sales.

No production migration, deployment, domain change or activation is authorized by the existence of this note.

## Continuation: browser journal and migration preflight

Read-only 2026-12-17 check: Primary migration history has 401 distinct versions; both the freshly fetched main `661d0df601f0ad497bd9c704c553859e99f9159b` and pilot branch carry 293 distinct versions (177 common, 224 live-only, 116 Git-only). These are version-name comparisons, not proof of divergent SQL content per entry. A1/A2 are not recorded in live history and their target objects remain absent. The existing A1/A2 files match their release SQL byte-for-byte. All six live canonical function definitions match the A2 preflight fingerprints (one overload each). This does not authorize an unrestricted database push or the shared trigger change. Do not recreate A1/A2, repair version rows, or run a blanket migration push; perform scoped history reconciliation, review and production-equivalent rehearsal first. Supabase CLI is not installed in this execution environment; no new timestamped migration was created or deployed.

The browser cash panel now binds to the server-confirmed shift, requires browser Web Locks and writable local storage, and persists the immutable request before dispatch. It checks server pending state before new sale/close, provides explicit same-ID recovery and exact ACK, and refuses corrupted, foreign-shift, or mismatching evidence. A close receipt is verified before clearing its marker. A lost close response retains the marker and requires authoritative operator recovery; automatic close-result retrieval after session unbinding is still pending. The source lock remains closed; this is not a production enablement or proof of browser/device UAT. VAT, transfer, discount and unsupported browsers remain blocked by the cash-only pilot.
