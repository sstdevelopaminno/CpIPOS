// Exact owner-approved UI scope, not an authorization token.
export const SUPHALAK_PHOTO_TENANT = "5abc8248-7218-43fa-8e93-a3c64b74b81e";
export const SUPHALAK_PHOTO_SOURCE_001 = "deb0edfd-28eb-4e4f-ac2b-b31521818f71";
export const SUPHALAK_PHOTO_TARGET_002 = "a0972f6d-204e-448d-afc1-535b3fdadf1c";

type PhotoScope = { tenantId: unknown; branchId: unknown; userId: unknown; branchRole: unknown };

export function isSuphalakBranch002PhotoScope(scope: PhotoScope, target: unknown): boolean {
  return scope.tenantId === SUPHALAK_PHOTO_TENANT &&
    (scope.branchId === SUPHALAK_PHOTO_SOURCE_001 || scope.branchId === SUPHALAK_PHOTO_TARGET_002) &&
    typeof scope.userId === "string" && scope.userId.length > 0 &&
    scope.branchRole === "owner" && target === SUPHALAK_PHOTO_TARGET_002;
}

// Recheck delegated POSTs independently of any client flag. Leave existing
// same-branch media and all unrelated tenants/branches on their original path.
export function requiresSuphalakDelegatedPhotoCheck(scope: PhotoScope, target: unknown): boolean {
  return scope.tenantId === SUPHALAK_PHOTO_TENANT && target === SUPHALAK_PHOTO_TARGET_002 &&
    scope.branchId !== SUPHALAK_PHOTO_TARGET_002;
}
