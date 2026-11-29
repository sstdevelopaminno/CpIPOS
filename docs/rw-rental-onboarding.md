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
