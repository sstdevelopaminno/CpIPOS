# CUSTOM RW rental onboarding and controlled catalog activation

CUSTOM Retail/Wholesale is a rentable CpiPOS mode, not a bespoke entitlement tied to one customer. Existing subscription and billing flow remains authoritative. A customer must have exactly one effective active/trial CUSTOM contract with retail_wholesale=true and no conflicting mode, an active tenant/branch, unlocked lifecycle and active owner. Do not set general_sale=true in the stored contract to simulate a license.

## Production release checkpoint
- Vercel production df39b20f: READY.
- Atomic catalog migration 20261129095926 installed; security invoker, service-only RPC, default false branch flag.
- PR #598 CI #3988 passed; separate migration-record commit workflow not found at inspection.
- RW_CATALOG_ENABLED and RW_LIVE_READINESS_ENABLED absent from visible production environment settings. Keep transfer and purchasing writes disabled.
- First pilot: Suphalak 1985 main branch. One current CUSTOM trial contract, owner, unlocked lifecycle. No branch enrollment yet.

## New rental branch (IT review)
1. Process rental request, package/mode and terms via current IT subscription workflow. Do not change existing prices or billing rules.
2. Record authenticated IT approver and real approval reference. Do not substitute the customer owner, choose an arbitrary IT profile or forge approval.
3. Review zero-opening catalog, stock and orders; existing data requires separate migration/reconciliation. Review tenant and branch offboarding: release table foreign keys have no cascade, so controlled cleanup of empty enrollment before deletion must be designed and tested. No enrollment until lifecycle acceptance.
4. Review and test scripts/sql/rw-catalog-rental-enroll-candidate.sql in disposable PostgreSQL before an authorized administrator runs it. No automatic enrollment; no public/service enrollment RPC. Future IT UI should derive approver from authenticated IT session, never from caller body.
5. When approved, enable RW_CATALOG_ENABLED only in production and redeploy tested commit. The environment flag is global, but write RPC requires individual branch enrollment; legacy RW recipe writers are blocked while global flag enabled. Ensure every new eligible rental branch receives the documented IT review before handover. Non-RW packages unchanged.
6. Perform actual product create/edit, SKU scan, printer layout and stock UAT using authorized customer session. No fabricated live transactions. Purchasing, warehouse execution, GL remain off until separate acceptance.

No approval identity was verified in the current release review; no production flags or enrollment changed by this candidate.

## Regression and command-time lifecycle guard
The operator template now calls a shared session-local invoker routine in scripts/sql/rw-catalog-rental-enroll-core.sql. No public/service enrollment RPC is created. Its actual approval logic is executed in the rollback-only multi-tenant PostgreSQL test. Two independent synthetic rentals (trial and active) can have the same SKU with independent IDs/prices. Test rejects non-IT approvers, short references, locked tenants, wrong branch, pre-existing data, duplicate approvals and conflicting sales modes. It also rejects cross-tenant create/edit and writes after rental locking or expiry. Candidate rw-catalog-rental-lifecycle-candidate.sql rechecks actor, entitlement and active/trial unlocked lifecycle after acquiring the catalogue advisory lock. This deliberately fails closed during grace until existing billing grace policy is explicitly reconciled. It does not alter contract or billing state.
Production preflight: 3 active IT support profiles, 1 effective RW contract, 0 enrolled branches; no authenticated IT actor verified for the approval record. No automatic provisioning or IT portal integration yet. Full offboarding, grace acceptance, and device UAT remain blockers. Do not enable RW_CATALOG_ENABLED until the exact candidate CI passes and the release lifecycle is accepted. No synthetic live rows.

## IT portal integration follow-up
- Existing Control Plane policy confirmed: `requireItSupport` reads; `requireItAdmin` mutates tenant entitlements. Production has 3 active nonarchived it_support profiles, 0 active nonarchived it_admin profiles. Do not promote a user or substitute a support/owner identity to approve.
- New dedicated status/approval page from `/it-admin/tenants` CUSTOM rows and panel in admin Features. GET is IT-only, no-store. POST is same-origin JSON, explicit confirmation/reference, server-derived actor, strict scope, production project and both feature flags. Support sees status only. No pricing, payment or contract modifications.
- SQL candidate `rw-it-rental-provisioning-candidate.sql`: non-exposed private definer with fixed search path to preserve release-table read-only service grant, public invoker callable only by service_role, independently verifies active it_admin, tenant/branch/owner/contract/runtime, rejects duplicate or existing data, inserts approval and audit log atomically. No direct client grant. No migration installed and no flags set. Existing manual template also requires it_admin.
- Catalogue lifecycle candidate now respects active/trial and unlocked, unexpired paid grace only when the existing effective CUSTOM contract remains valid. Provisional payment review and missing runtime fail closed until policy reconciliation; new approvals require active/trial. No change to global billing policy.
- Final CI must pass on exact final commit, and security review/offboarding acceptance must precede installation/activation. Existing release foreign keys and future warehouse deletion protections need catalog-only cleanup design; do not delete live data or create live synthetic transactions. Hardware requires actual printer/scanner and authenticated customer session.
