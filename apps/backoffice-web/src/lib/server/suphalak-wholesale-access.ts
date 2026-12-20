import "server-only";
import { suphalakWholesaleEnabled } from "@/lib/retail-wholesale/suphalak-wholesale";
import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";
// Dormant by default; no production configuration change in this PR.
export function suphalakWholesaleRollout(tenantId: unknown, branchId: unknown) {
  return suphalakWholesaleEnabled(tenantId, branchId, process.env.RW_SUPHALAK_WHOLESALE_ENABLED);
}
export async function requireSuphalakWholesaleScope(tenantId: string, branchId: string) {
  return suphalakWholesaleRollout(tenantId, branchId) &&
    await getCustomPosStockUiMode(tenantId,{strictWrite:true}) === "retail_wholesale";
}
