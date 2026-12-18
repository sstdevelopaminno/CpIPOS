import "server-only";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isCustomRestaurantBranchAuthorized } from "@/lib/server/custom-restaurant-access";

/** Explicit operational allowlist; no existing branch is switched by deploying code.
 * Both flags, branch plus grant, and the reviewed DB release marker are required. */
export function restaurantReleaseConfigured(branchId: string): boolean {
  return process.env.CUSTOM_RESTAURANT_ORDER_WRITER_RELEASED === "true" &&
    process.env.CUSTOM_RESTAURANT_FOOD_TICKETS_RELEASED === "true" &&
    (process.env.CUSTOM_RESTAURANT_RELEASE_BRANCH_IDS ?? "").split(",").map(x => x.trim()).includes(branchId);
}
export async function restaurantCheckoutReady(tenantId: string, branchId: string): Promise<boolean> {
  if (!restaurantReleaseConfigured(branchId)) return false;
  if (!await isCustomRestaurantBranchAuthorized(tenantId, branchId)) return false;
  const marker = await getSupabaseServiceClient().from("custom_restaurant_checkout_release_guard")
    .select("version").eq("version", 1).maybeSingle();
  return !marker.error && marker.data?.version === 1;
}
