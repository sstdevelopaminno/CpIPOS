import { POS118_DEVICE_ID, POS118_PRINT_PROFILE_IDS, POS118_PRINT_SCOPE } from "@/lib/printing/pos118-checkout-print-status";
import { resolvePrinterRoutes } from "@/lib/printing/printer-routing-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";

export const POS118_QA59_QR_PROFILE = POS118_PRINT_PROFILE_IDS[1];
export const POS118_QA59_QR_PRINTER_DEVICE = "b9833c1f-9c4d-4563-9f55-bd8122e4831a";
const PROFILE = POS118_QA59_QR_PROFILE;
const PRINTER_DEVICE = POS118_QA59_QR_PRINTER_DEVICE;
const PRINT_AGENT = "70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd";
const MAC = "AB:0A:01:6C:49:AE";
const modes = new Set(["group192-8ms-qa55", "group192-5ms-qa55", "group834-8ms-qa55"]);

// Claim routing gives explicit agent IDs precedence over device codes. Require
// the effective ID list to contain exactly the independently verified agent.
function isExclusiveQa59Agent(metadata: Record<string, unknown>) {
  const assigned = metadata.assigned_agent_id ?? metadata.assigned_agent_ids ?? metadata.agent_id ?? metadata.agent_ids;
  const ids = typeof assigned === "string" ? [assigned.trim()] : Array.isArray(assigned) ? assigned.map(value => typeof value === "string" ? value.trim() : "") : [];
  return ids.length === 1 && ids[0] === PRINT_AGENT;
}


type Auth = Parameters<typeof resolvePrinterRoutes>[0]["auth"];

// Shared read-only capability check. Issuance never advertises the native path
// until this exact agent and assignment are ready; enqueue rechecks it afresh.
export async function getReadyPos118Qa59QrRoute(auth: Auth) {
  if (auth.tenantId !== POS118_PRINT_SCOPE.tenant_id || auth.branchId !== POS118_PRINT_SCOPE.branch_id) return null;
  const db = getSupabaseServiceClient();
  const [agent, routes] = await Promise.all([
    db.from("print_agents").select("id,app_version,last_seen_at,metadata").eq("id",PRINT_AGENT).eq("tenant_id",auth.tenantId).eq("branch_id",auth.branchId).eq("device_id",POS118_DEVICE_ID).eq("device_code","POS-118").eq("status","active").maybeSingle(),
    resolvePrinterRoutes({auth,purpose:"receipt",runtimeDeviceCode:"POS-118",legacyRole:"receipt"})
  ]);
  if (agent.error) throw new Error("scoped_agent_lookup_failed");
    const a=agent.data;
    const age=a?Date.now()-Date.parse(a.last_seen_at??""):NaN;
    if(!a||a.app_version!=="1.0.36"||String(a.metadata?.app_version_code)!=="59"||a.metadata?.qa55_receipt_ready!==true||!Number.isFinite(age)||age<0||age>120_000) return null;
    const r=routes[0];
    const m=r?.printer.metadata??{};
    if(!r||routes.length!==1||r.source!=="assignment"||r.purpose!=="receipt"||r.printerDeviceId!==PRINTER_DEVICE||r.runtimeDeviceCode!=="POS-118"||r.copies!==1||
       r.printer.id!==PROFILE||!r.printer.enabled||r.printer.printer_role!=="receipt"||r.printer.connection_type!=="BLUETOOTH_BRIDGE"||r.printer.paper_width_mm!==80||
       m.bluetooth_address!==MAC||(m.bluetooth_mac!=null&&m.bluetooth_mac!==""&&m.bluetooth_mac!==MAC)||m.transport_mode!=="bluetooth"||
       m.agent_device_code!=="POS-118"||!isExclusiveQa59Agent(m)||m.qa_only!==true||m.qa55_live_receipt_enabled!==true||m.qa59_table_qr_enabled!==true||m.auto_cut!==true||!modes.has(String(m.qa55_raster_mode))) return null;
    return r;
}
