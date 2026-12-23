import { isPos118GuardedClaimEnabled } from "./pos118-private-printer-claim";
import "server-only";

import type { requirePosSession } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { resolvePrinterRoutes } from "@/lib/printing/printer-routing-service";
import { isPos118PrintScope, POS118_DEVICE_ID, POS118_PRINT_PROFILE_IDS } from "./pos118-checkout-print-status";

type Auth = Parameters<typeof resolvePrinterRoutes>[0]["auth"];
type Session = Awaited<ReturnType<typeof requirePosSession>>["session"];
const PROFILE = POS118_PRINT_PROFILE_IDS[1];
const PRIVATE_DEVICE = "b9833c1f-9c4d-4563-9f55-bd8122e4831a";
const PRINT_AGENT = "70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd";
const MAC = "AB:0A:01:6C:49:AE";
const PRESETS = new Set(["group192-8ms-qa55","group192-5ms-qa55","group834-8ms-qa55"]);

function exclusiveAgent(metadata: Record<string,unknown>) {
  const assigned=metadata.assigned_agent_id ?? metadata.assigned_agent_ids ?? metadata.agent_id ?? metadata.agent_ids;
  const ids=typeof assigned==="string"?[assigned.trim()]:Array.isArray(assigned)?assigned.map(v=>typeof v==="string"?v.trim():""):[];
  return ids.length===1 && ids[0]===PRINT_AGENT;
}

/**
 * Read-only/unmounted QA61 readiness. A future authorized caller must also
 * validate the canonical unpaid order and atomically gate enqueue, never
 * substitute these checks for fresh payment/order/shift authorization.
 * Missing or ambiguous readiness MUST NOT generate a legacy print job.
 */
export async function getReadyPos118VerifiedNoticeRoute(auth:Auth,session:Session) {
  if (!isPos118GuardedClaimEnabled()) return null;
  if (!isPos118PrintScope(session) || session.device_id!==POS118_DEVICE_ID ||
    session.status!=="active" || !session.shift_id ||
    !["owner","manager","staff"].includes(session.role) ||
    auth.tenantId!==session.tenant_id || auth.branchId!==session.branch_id ||
    auth.userId!==session.user_id || auth.branchRole!==session.role) return null;
  const db=getSupabaseServiceClient();
  const [agent,device,routes]=await Promise.all([
    db.from("print_agents").select("id,app_version,last_seen_at,metadata")
      .eq("id",PRINT_AGENT).eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id)
      .eq("device_id",POS118_DEVICE_ID).eq("device_code","POS-118").eq("status","active").maybeSingle(),
    db.from("printer_devices").select("id,printer_profile_id,status,is_active,runtime_device_code")
      .eq("id",PRIVATE_DEVICE).eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id)
      .eq("printer_profile_id",PROFILE).eq("runtime_device_code","POS-118")
      .eq("is_active",true).maybeSingle(),
    // Legacy fallback may be returned by this existing resolver; accept only
    // exactly one actual payment-slip assignment for the nominated station.
    resolvePrinterRoutes({auth,purpose:"payment_slip",runtimeDeviceCode:"POS-118",legacyRole:"receipt"})
  ]);
  if (agent.error || device.error) throw new Error("pos118_notice_readiness_lookup_failed");
  const a=agent.data,d=device.data;
  const age=a?Date.now()-Date.parse(a.last_seen_at??""):NaN;
  if(!a || a.id!==PRINT_AGENT || a.app_version!=="1.0.36" ||
    String(a.metadata?.app_version_code)!=="61" || a.metadata?.runtime!=="android_native_print_agent" ||
    a.metadata?.qa55_receipt_ready!==true || !Number.isFinite(age) || age<0 || age>120_000 ||
    !d || d.id!==PRIVATE_DEVICE || d.printer_profile_id!==PROFILE ||
    d.is_active!==true || d.status!=="online" || d.runtime_device_code!=="POS-118") return null;

  const r=routes[0],m=r?.printer.metadata??{};
  if(!r || routes.length!==1 || r.source!=="assignment" || r.purpose!=="payment_slip" ||
    r.printerDeviceId!==PRIVATE_DEVICE || r.runtimeDeviceCode!=="POS-118" || r.copies!==1 ||
    r.printer.id!==PROFILE || r.printer.tenant_id!==session.tenant_id || r.printer.branch_id!==session.branch_id ||
    !r.printer.enabled || r.printer.printer_role!=="receipt" ||
    r.printer.connection_type!=="BLUETOOTH_BRIDGE" || r.printer.paper_width_mm!==80 ||
    m.bluetooth_address!==MAC || (m.bluetooth_mac!=null && m.bluetooth_mac!=="" && m.bluetooth_mac!==MAC) ||
    m.transport_mode!=="bluetooth" || m.agent_device_code!=="POS-118" || !exclusiveAgent(m) ||
    m.qa_only!==true || m.qa55_live_receipt_enabled!==true || m.qa61_verified_payment_notice_enabled!==true ||
    m.auto_cut!==true || !PRESETS.has(String(m.qa55_raster_mode)) ||
    // Self-Test did not cut on this device. Keep notice admission dormant
    // until hardware calibration is explicitly verified, never guess a dialect.
    m.qa60_cutter_calibrated!==true || m.cut_mode!=="full" ||
    !["feed","legacy"].includes(String(m.cut_command_variant))) return null;
  return r;
}

