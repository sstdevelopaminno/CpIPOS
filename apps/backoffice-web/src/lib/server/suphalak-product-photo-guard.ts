import { hasBranchFeature } from "@/lib/feature-gate";
import { PosGuardError, requirePermission, type PosSessionScope } from "@/lib/pos-session-guard";
import { catalogTargetAllowed } from "@/lib/retail-wholesale/catalog-branch-scope";
import { rwCatalogReleaseAllowed } from "@/lib/retail-wholesale/catalog-access";
import { isSuphalakBranch002PhotoScope, requiresSuphalakDelegatedPhotoCheck } from "@/lib/retail-wholesale/suphalak-product-photo-scope";
import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";

export async function assertSuphalakDelegatedPhotoUpload(scope: PosSessionScope, target: string | null, request: Request) {
  const auth = { tenantId: scope.session.tenant_id, branchId: scope.session.branch_id, userId: scope.session.user_id, branchRole: scope.session.role };
  if (!requiresSuphalakDelegatedPhotoCheck(auth, target)) return;
  const deny = () => new PosGuardError("product_media_delegation_forbidden", "ไม่มีสิทธิ์เพิ่มรูปข้ามสาขา กรุณาเข้าสาขา 002 โดยตรง", 403);
  if (!target || !isSuphalakBranch002PhotoScope(auth, target) ||
      request.headers.get("origin") !== new URL(request.url).origin ||
      process.env.RW_CATALOG_ENABLED !== "true") throw deny();
  requirePermission(scope, "inventory:view");
  // Re-read the actual source owner role; the ordinary POS role cache can be stale.
  const db = getPrimarySupabaseServiceClient();
  const membership = await db.from("user_branch_roles").select("role")
    .eq("tenant_id", auth.tenantId).eq("branch_id", auth.branchId).eq("user_id", auth.userId).maybeSingle();
  if (membership.error || membership.data?.role !== "owner") throw deny();
  // Authoritative source membership, target active branch and both feature gates.
  if (await getCustomPosStockUiMode(auth.tenantId, { strictWrite: true }) !== "retail_wholesale" ||
      !await hasBranchFeature(auth.tenantId, auth.branchId, "stock_management") ||
      !await catalogTargetAllowed(auth, target)) throw deny();
  const { data, error } = await db.from("rw_live_branch_release")
    .select("stage,catalog_enabled").eq("tenant_id", auth.tenantId).eq("branch_id", target).maybeSingle();
  if (error || !rwCatalogReleaseAllowed(data)) throw deny();
}
