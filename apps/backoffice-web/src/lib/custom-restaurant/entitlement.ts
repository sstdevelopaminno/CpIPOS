export const CUSTOM_RESTAURANT_FRANCHISE_FEATURE = "custom_restaurant_franchise";

type Override = { feature_code: string; branch_id: string | null; is_enabled: boolean | null };

/** An explicit branch decision wins; missing and duplicate decisions fail closed.
 * The caller must use authenticated tenant-scoped rows and separately check
 * the current contract, exact restaurant mode and active feature catalog. */
export function hasExplicitRestaurantGrant(rows: readonly Override[], branchId: string): boolean {
  if (!branchId) return false;
  const matching = rows.filter(row => row.feature_code === CUSTOM_RESTAURANT_FRANCHISE_FEATURE);
  const tenant = matching.filter(row => row.branch_id === null);
  const branch = matching.filter(row => row.branch_id === branchId);
  if (tenant.length > 1 || branch.length > 1) return false;
  return (branch[0] ?? tenant[0])?.is_enabled === true;
}

type ScopedSnapshot = { tenant_id?: string; branch_id?: string; is_custom?: boolean; features?: Record<string, boolean> };
export function readRestaurantGrantScope(snapshot: ScopedSnapshot | null | undefined): string | null {
  if (!snapshot?.tenant_id || !snapshot.branch_id || snapshot.is_custom !== true ||
      snapshot.features?.[CUSTOM_RESTAURANT_FRANCHISE_FEATURE] !== true) return null;
  return snapshot.tenant_id + ":" + snapshot.branch_id;
}
