# RW warehouse staff and mobile stock count — release contract
Requested scope: Retail & Wholesale CUSTOM only, before merging #690. Production continues on #689. No production activation, schema write or role grant.

## Confirmed source and database constraints
- Live public.branch_role currently has owner, manager, staff, kitchen, accountant; warehouse_staff does not exist.
- apps/backoffice-web/src/lib/pos-session-guard.ts normalizeSessionRole/normalizeRole and pos-api-auth.ts normalizeBranchRole currently default unknown roles to staff. Existing staff receives sales/shift permissions. Adding a role selector/enum alone is unsafe.
- POS user creation/edit is handled by components/pos/pos-users-module.tsx and app/api/pos/users/route.ts; staff PIN handling includes cancellation-approval policy. Do not reuse cancellation approval as warehouse authorization.
- Existing branch stock session API checks owner/manager, strict retail_wholesale mode, current branch, release and existing atomic RPC. SQL writer calls rw_require_live_actor_v1 and records adjustment authority; no client-supplied actor, approver or fake PIN evidence.
- QR entry is a branch locator only, not proof of identity. The initial source implementation requires the existing authenticated owner/manager POS session, matching branch and separately gated RW_MOBILE_COUNT_ENABLED. It reuses existing atomic stock writer and checks product/cost availability. Never grant a role or auto-login from QR.
- Native BarcodeDetector is optional; unsupported browsers use keyboard/manual scan. Dedicated standalone PIN login, iOS camera compatibility and large-catalog server lookup still require implementation.

## Proposed role and privilege boundary (owner requested warehouse operations)
Use a distinct warehouse_staff branch role; never alias to staff, manager, owner or accountant. Preserve existing roles' permissions. Only tenant owner may provision or revoke warehouse staff within that tenant's allowed branch; employee code is an identifier, not a password. A separate PIN must authenticate against the authoritative profile with unique scoped identification, bounded attempts, no PIN/token in logs or QR. No shared POS sales/shift session by default. A dedicated short-lived inventory session must be revocable, tied to exact live branch membership, active user and RW entitlement, and barred from sales, refunds, finance, user management and approvals. Preserve device restrictions; do not register mobile as a POS terminal automatically. Require fresh DB identity and scope on writes.

Allowed operations after separately verified implementation:
- inventory read, scoped non-price catalog creation/edit, count correction with server-authorized actor, stock addition/subtraction with immutable audit and idempotent exact replay;
- warehouse intake / transfer draft / destination receipt only under existing document and quantity state machines, after separate authorization implementation;
- no cost/price editing, destructive product deletion, finance, billing or PO/transfer approval by warehouse_staff. Owner/manager opening balance and valuation rules remain in force; zero balance with unverified cost is not a permission to invent cost.

## Remaining implementation order
1. Register enum migration only after auditing all database dependencies, generated types, auth-context, login/session normalization, role policy, users API, user settings, navigation and native clients. Unknown roles fail closed; no fallback to sales permissions. No broad change to other modes. Test actual live auth fixture and membership revocation.
2. Add Warehouse Staff selection (Thai/English/Lao as applicable) to owner user management only under strict RW capability. Explicitly reject non-RW provisioning and role injection. PIN setup independent of cancel-bill approval. Revoke existing sessions when role changes.
3. Provide QR landing outside mandatory POS terminal/shift flow. Exact employee code + PIN, distributed rate limiting and dedicated branch-bound inventory session, verify all server-side. QR must contain no secret; wrong branch never silently falls back. Expired and revoked sessions must fail closed. Dedicated scanner support on iOS/Android/tablet; no camera frames sent to server.
4. Dedicated bounded barcode lookup for large catalogs, exact active SKU in tenant/branch, no full-catalog download or unknown stock shown as zero. Reuse canonical stock atomic writer with explicit new warehouse authority and live membership checks inside transaction. Keep existing opening-cost and negative-stock fences; add reason/audit/replay tests. Separate document approval from warehouse receipt/dispatch.
5. Exact-head CI, Code/Security Review, migration rehearsal + production release prerequisites and physical mobile/scanner UAT. Do not merge #690 until user scope is completed and gates verified. Keep #685 and prior uninstalled #689 migrations independent.

## Acceptance
Cross-tenant, wrong branch, stale membership, revoked PIN/session, owner/manager/warehouse staff correct branch, cashier/accountant/kitchen/IT denial, blocked package, non-RW, duplicate scan, two concurrent adjustments, timeout exact retry, insufficient stock, unknown cost, opening-balance authorization, scan malformed/ambiguous barcode, camera denial/timeout, Thai/English labels, no sales/shift access or financial authority for warehouse session. Test mobile web, Android tablet and Windows/PWA compatibility; native app changes only if required. No claim of physical UAT before real evidence.
