import "server-only";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { suphalakWholesaleEnabled } from "@/lib/retail-wholesale/suphalak-wholesale";
import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";
// Dormant by default; no production configuration change in this PR.
export function suphalakWholesaleRollout(tenantId: unknown, branchId: unknown) {
  return suphalakWholesaleEnabled(tenantId, branchId, process.env.RW_SUPHALAK_WHOLESALE_ENABLED);
}
export async function requireSuphalakWholesaleScope(tenantId: string, branchId: string) {
  if (!suphalakWholesaleRollout(tenantId, branchId)) return false;
  try {
    if (await getCustomPosStockUiMode(tenantId,{strictWrite:true}) !== "retail_wholesale") return false;
    const {data,error} = await getSupabaseServiceClient().rpc("suphalak_wholesale_ready_v1", {
      p_tenant_id:tenantId,p_branch_id:branchId
    });
    return !error && data === true;
  } catch {
    return false;
  }
}
