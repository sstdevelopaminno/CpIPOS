import "server-only";
import { CUSTOM_RESTAURANT_FRANCHISE_FEATURE, hasExplicitRestaurantGrant } from "@/lib/custom-restaurant/entitlement";
import { isCustomRestaurantCashierModeEnabled } from "@/lib/custom-sales-entitlements";
import { hasBranchFeature } from "@/lib/feature-gate";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";

/** Authoritative, uncached explicit decision for new CUSTOM restaurant writes.
 * The session guard independently validates tenant, active branch and access. */
export async function isCustomRestaurantBranchAuthorized(tenantId: string, branchId: string): Promise<boolean> {
  if (!tenantId || !branchId) return false;
  const db = getSupabaseServiceClient();
  // Unlicensed stores incur only the indexed feature-override read.
  const overrides = await db.from("tenant_feature_subscriptions").select("feature_code,branch_id,is_enabled")
    .eq("tenant_id", tenantId).eq("feature_code", CUSTOM_RESTAURANT_FRANCHISE_FEATURE)
    .or(`branch_id.is.null,branch_id.eq.${branchId}`);
  if (overrides.error || !hasExplicitRestaurantGrant(overrides.data ?? [], branchId)) return false;
  const [contract, catalog] = await Promise.all([
    db.from("tenant_subscription_contracts").select("package_id,status,metadata,ended_at")
      .eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("package_feature_catalog").select("is_active").eq("code", CUSTOM_RESTAURANT_FRANCHISE_FEATURE).maybeSingle()
  ]);
  const current = contract.data;
  if (contract.error || catalog.error || !current?.package_id ||
      (current.status !== "active" && current.status !== "trial") ||
      (current.ended_at && !(Date.parse(current.ended_at) > Date.now())) ||
      catalog.data?.is_active !== true ||
      !isCustomRestaurantCashierModeEnabled((current.metadata as Record<string, unknown> | null)?.sales_modes)) return false;
  const pkg = await db.from("subscription_packages").select("code").eq("id", current.package_id).maybeSingle();
  if (pkg.error || String(pkg.data?.code ?? "").toLowerCase() !== "custom") return false;
  return hasBranchFeature(tenantId, branchId, CUSTOM_RESTAURANT_FRANCHISE_FEATURE);
}
