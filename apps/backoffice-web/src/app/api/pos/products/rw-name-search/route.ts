import { FeatureGateError, requireTenantFeature } from "@/lib/feature-gate";
import { fail, ok } from "@/lib/http";
import { PosGuardError, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { rwProductNamePattern } from "@/lib/retail-wholesale/name-search";
import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";

export async function GET(request: Request) {
  try {
    const scope = await requirePosSession();
    requirePermission(scope, "sales:enter");
    const { tenant_id: tenantId, branch_id: branchId } = scope.session;
    const [mode] = await Promise.all([
      getCustomPosStockUiMode(tenantId),
      requireTenantFeature(tenantId, "core_pos_sales", branchId),
      requireTenantFeature(tenantId, "barcode_scanner_mode", branchId)
    ]);
    if (mode !== "retail_wholesale") return fail("rw_name_search_forbidden", "RW search is not enabled.", 403);
    const pattern = rwProductNamePattern(new URL(request.url).searchParams.get("q") ?? "");
    if (!pattern) return fail("invalid_name_query", "Enter 2–80 characters.", 422);
    const { data, error } = await getSupabaseServiceClient().from("products")
      .select("id,sku,name")
      .eq("tenant_id", tenantId)
      .eq("branch_id", branchId)
      .eq("is_active", true)
      .is("deleted_at", null)
      .not("sku", "is", null)
      .ilike("name", pattern)
      .order("name").order("id").limit(21);
    if (error) return fail("rw_name_search_failed", "Product search failed.", 500);
    const rows = data ?? [];
    const response = ok({ products: rows.slice(0, 20), more: rows.length > 20 });
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  } catch (error) {
    if (error instanceof FeatureGateError || error instanceof PosGuardError) return fail(error.code, error.message, error.status);
    return fail("rw_name_search_failed", "Product search failed.", 500);
  }
}
