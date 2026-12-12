import "server-only";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { requireOpticalRetailEntitlement } from "@/lib/server/optical-entitlement";
import { isUnboundPrivilegedSession, type TerminalOccupancySession, type OpticalTerminalOccupancyContext } from "@/lib/server/pos-device-session-rules";

/** Read-only and fail closed: never infer a free terminal from an incomplete shift lookup. */
export async function readOpticalTerminalOccupancyContext(
  tenantId: string,
  branchId: string,
  sessions: TerminalOccupancySession[]
): Promise<OpticalTerminalOccupancyContext | null> {
  if (!sessions.some(isUnboundPrivilegedSession)) return null;
  if (!await requireOpticalRetailEntitlement(tenantId)) return null;
  const result = await getSupabaseServiceClient().from("shifts")
    .select("device_code", { count: "exact" })
    .eq("tenant_id", tenantId).eq("branch_id", branchId).eq("status", "open");
  if (result.error || result.count === null || result.count !== result.data?.length) {
    throw new Error("optical_terminal_shift_lookup_incomplete");
  }
  const openDeviceCodes = new Set<string>();
  let hasUnscopedOpenShift = false;
  for (const row of result.data ?? []) {
    const code = typeof row.device_code === "string" ? row.device_code.trim().toUpperCase() : "";
    if (code) openDeviceCodes.add(code);
    else hasUnscopedOpenShift = true;
  }
  return { openDeviceCodes, hasUnscopedOpenShift };
}
