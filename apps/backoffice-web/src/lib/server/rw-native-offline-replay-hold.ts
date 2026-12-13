import { getCustomPosStockUiMode } from "@/lib/server/custom-stock-ui-policy";

// The legacy Windows queue has no durable tenant/branch binding. Do not auto
// create or settle its identified RW replay until reconciliation is authorized.
// A client-supplied prefix is only a protocol hint, never an auth boundary.
export async function checkRwNativeOfflineReplayHold(
  key: string | null | undefined,
  tenantId: string | null | undefined,
  branchId: string | null | undefined
): Promise<{code:string;message:string;status:number} | null> {
  if (!/^windows-offline-(order|payment):/i.test(key?.trim() ?? "")) return null;
  return holdRwReplayScope(tenantId, branchId);
}

// A duplicate returned by the canonical RPC is server evidence, independent of
// a caller's key prefix. Do not re-enrich or re-settle the original RW order.
export async function checkRwDuplicateOrderHold(
  duplicate: unknown, tenantId: string | null | undefined, branchId: string | null | undefined
) {
  if (duplicate === false) return null;
  return holdRwReplayScope(tenantId, branchId);
}

async function holdRwReplayScope(
  tenantId: string | null | undefined, branchId: string | null | undefined
): Promise<{code:string;message:string;status:number} | null> {
  try {
    if (!tenantId || !branchId) throw new Error("missing scope");
    if (await getCustomPosStockUiMode(tenantId, {strictWrite:true}) !== "retail_wholesale") return null;
    return {code:"rw_offline_reconciliation_required",status:409,message:"Offline order/payment needs reconciliation. Preserve the local queue; do not collect payment again."};
  } catch {
    return {code:"rw_offline_scope_unavailable",status:503,message:"Cannot verify replay scope. Preserve the local queue."};
  }
}
