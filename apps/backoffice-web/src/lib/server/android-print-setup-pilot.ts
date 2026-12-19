import "server-only";
import { PosGuardError, requirePosSession, type PosSessionRow } from "@/lib/pos-session-guard";
import { getPrinterSettingsAuthContext } from "@/lib/printing/printer-settings-auth";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";

type PilotScope = Pick<PosSessionRow, "tenant_id" | "branch_id" | "device_id">;

// Do not put the scope in NEXT_PUBLIC_* variables. A blank or malformed value
// disables the new flow. No wildcards, prefixes, branch-wide or tenant-wide activation.
export function isAndroidPrintSetupPilot(session: PilotScope, configured = process.env.CPIPOS_ANDROID_PRINT_SETUP_PILOT_SCOPE): boolean {
  if (!configured || !session.tenant_id || !session.branch_id || !session.device_id) return false;
  const parts = configured.trim().split(":");
  if (parts.length !== 3 || parts.some(part => !part || !/^[a-zA-Z0-9-]+$/.test(part))) return false;
  return parts[0] === session.tenant_id && parts[1] === session.branch_id && parts[2] === session.device_id;
}

export function assertAndroidPrintSetupPilot(session: PilotScope) {
  if (!isAndroidPrintSetupPilot(session)) {
    throw new PosGuardError("print_setup_pilot_not_enabled", "ระบบตั้งค่าเครื่องพิมพ์ใหม่ยังไม่เปิดใช้กับเครื่อง POS นี้", 403);
  }
}

export async function getPilotPrinterSettingsAuthContext() {
  const { session } = await requirePosSession();
  assertAndroidPrintSetupPilot(session);
  const auth = await getPrinterSettingsAuthContext();
  if (auth.tenantId !== session.tenant_id || auth.branchId !== session.branch_id || !session.device_code) {
    throw new PosGuardError("print_setup_pilot_scope_invalid", "เครื่อง POS ไม่ตรงกับการตั้งค่าที่อนุญาต", 403);
  }
  const { data, error } = await getPrimarySupabaseServiceClient().from("branch_devices").select("id")
    .eq("id", session.device_id!).eq("tenant_id", session.tenant_id).eq("branch_id", session.branch_id)
    .eq("device_code", session.device_code).eq("device_type", "pos_terminal")
    .eq("status", "active").eq("is_active", true).eq("is_locked", false).maybeSingle();
  if (error || !data) throw new PosGuardError("print_setup_pilot_device_unavailable", "เครื่อง POS ทดสอบไม่พร้อมใช้งาน", 403);
  return { ...auth, posDeviceCode: session.device_code };
}
