import "server-only";
import type { AuthContext } from "@/lib/auth-context";
import { PosGuardError } from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { appendPrinterDeviceHistory, type SyncPrinterDeviceInput } from "@/lib/printing/printer-device-registry";

type PilotAuth = AuthContext & { posDeviceCode: string };
type PilotDevice = { id: string; runtime_device_code: string | null; connection_mode: string; is_active: boolean; printer_device_assignments: Array<{ purpose: string; is_default: boolean }> | null };
const PURPOSES = new Set(["receipt", "reprint", "shift_report", "payment_slip", "cash_drawer"]);
function protectedRoute(): never {
  throw new PosGuardError("print_setup_pilot_shared_route_protected", "ไม่อนุญาตให้เปลี่ยนเส้นทางเครื่องพิมพ์เดิมหรือเครื่องพิมพ์ครัว", 403);
}

async function readPilotDevice(auth: PilotAuth, profileId: string): Promise<PilotDevice | null> {
  if (!auth.tenantId || !auth.branchId || !auth.posDeviceCode || (auth.branchRole !== "manager" && auth.branchRole !== "owner")) protectedRoute();
  const supabase = getSupabaseServiceClient();
  const { data, error } = await supabase.from("printer_devices")
    .select("id,runtime_device_code,connection_mode,is_active,printer_device_assignments(purpose,is_default)")
    .eq("tenant_id", auth.tenantId).eq("branch_id", auth.branchId).eq("printer_profile_id", profileId).maybeSingle<PilotDevice>();
  if (error) throw new Error(error.message);
  if (data && (data.runtime_device_code !== auth.posDeviceCode || data.connection_mode !== "bluetooth" || !data.is_active ||
    (data.printer_device_assignments ?? []).some(assignment => !PURPOSES.has(assignment.purpose) || assignment.is_default))) protectedRoute();
  return data;
}

// Check before mutating the profile; a legacy branch default may not be changed
// even when its device metadata looks like an unbound local Bluetooth printer.
export async function assertPilotProfileEditable(auth: PilotAuth, profileId: string) {
  if (!await readPilotDevice(auth, profileId)) protectedRoute();
  const { data, error } = await getSupabaseServiceClient().from("kitchen_zones").select("id")
    .eq("tenant_id", auth.tenantId!).eq("branch_id", auth.branchId!).eq("default_printer_id", profileId).limit(1);
  if (error) throw new Error(error.message);
  if (data?.length) protectedRoute();
}

// Deliberately does NOT call syncPrinterDevice: that shared function changes
// kitchen_zones.default_printer_id for an entire branch. This setup pilot only
// writes this terminal's Bluetooth device, its receipt assignments and history.
export async function syncPilotPrinterDevice(auth: PilotAuth, input: SyncPrinterDeviceInput) {
  if (input.connectionMode !== "bluetooth" || input.runtimeDeviceCode !== auth.posDeviceCode) protectedRoute();
  const assignments = input.assignments?.length
    ? input.assignments
    : [...new Set(input.purposes)].map(purpose => ({ purpose, zoneKey: "", isDefault: false, copies: 1 }));
  if (assignments.some(a => !PURPOSES.has(a.purpose) || a.isDefault || Boolean(a.zoneKey))) protectedRoute();
  const existing = await readPilotDevice(auth, input.printerProfileId);
  if (input.eventType === "updated" && !existing) protectedRoute();
  const supabase = getSupabaseServiceClient();
  const now = new Date().toISOString();
  const payload = {
    tenant_id: auth.tenantId!, branch_id: auth.branchId!, printer_profile_id: input.printerProfileId,
    display_name: input.displayName.trim(), brand: input.brand ?? null, model: input.model ?? null,
    connection_mode: "bluetooth", paper_width_mm: input.paperWidthMm,
    device_fingerprint: input.deviceFingerprint ?? null, runtime_device_code: auth.posDeviceCode,
    status: "checking", capabilities: input.capabilities ?? {}, is_active: true,
    disconnected_at: null, metadata: input.metadata ?? {}, created_by: auth.userId, updated_at: now
  };
  const query = existing
    ? supabase.from("printer_devices").update(payload).eq("id", existing.id)
        .eq("tenant_id", auth.tenantId!).eq("branch_id", auth.branchId!).eq("printer_profile_id", input.printerProfileId)
        .eq("runtime_device_code", auth.posDeviceCode).eq("connection_mode", "bluetooth").eq("is_active", true)
    : supabase.from("printer_devices").insert(payload);
  const { data: device, error } = await query.select("id,printer_profile_id,display_name,brand,model,connection_mode,paper_width_mm,status,capabilities,last_seen_at,is_active,metadata,created_at,updated_at").maybeSingle();
  if (error || !device) throw new Error(error?.message ?? "printer_device_not_found");
  const { error: assignmentDeleteError } = await supabase.from("printer_device_assignments").delete()
    .eq("printer_device_id", device.id).eq("tenant_id", auth.tenantId!).eq("branch_id", auth.branchId!);
  if (assignmentDeleteError) throw new Error(assignmentDeleteError.message);
  if (assignments.length) {
    const { error: assignmentError } = await supabase.from("printer_device_assignments").insert(assignments.map(a => ({
      tenant_id: auth.tenantId!, branch_id: auth.branchId!, printer_device_id: device.id,
      purpose: a.purpose, zone_key: "", is_enabled: true, is_default: false, copies: Math.max(1, Math.min(20, Math.trunc(Number(a.copies) || 1)))
    })));
    if (assignmentError) throw new Error(assignmentError.message);
  }
  await appendPrinterDeviceHistory(auth, {
    printerDeviceId: device.id, printerProfileId: input.printerProfileId, eventType: input.eventType ?? "connected",
    deviceName: input.displayName, brand: input.brand, model: input.model, connectionMode: "bluetooth",
    paperWidthMm: input.paperWidthMm, details: { assignments, purposes: input.purposes, fingerprint: input.deviceFingerprint, runtime_device_code: auth.posDeviceCode, setup_pilot: true }
  });
  return device;
}
