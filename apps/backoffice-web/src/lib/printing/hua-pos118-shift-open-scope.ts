import type { AuthContext } from "@/lib/auth-context";
import type { PosSessionRow } from "@/lib/pos-session-guard";
import type { ResolvedPrinterRoute } from "./printer-routing-service";

// Private customer pilot; no entitlement or routing changes for any other scope.
const TENANT = "81c69db0-930a-4312-9319-80fcf61b4449";
const BRANCH = "98845064-c288-42ad-bf7c-80185e40c90b";
const DEVICE = "POS-118";
const PROFILE = "684da171-58d4-40b8-a298-74bc14676693";
const PRINTER_DEVICE = "9deffcdf-a4a6-4f9d-b2aa-6a335a4ec5dc";
const REPLACEMENT_PROFILE = "02ee72c8-083f-4c6c-a101-2acddd6b5a5a";
const REPLACEMENT_PRINTER_DEVICE = "b9833c1f-9c4d-4563-9f55-bd8122e4831a";
const POS_DEVICE_ID = "03af6b52-18e3-4a55-a480-8d10ba51d354";
const REPLACEMENT_MAC = "AB:0A:01:6C:49:AE";

export function isHuaPos118ShiftOpenScope(
  auth: AuthContext, session: PosSessionRow | undefined, runtimeDeviceCode: string | null | undefined
): boolean {
  return Boolean(session && session.status === "active" && session.device_id &&
    auth.platformRole === "tenant_user" && auth.tenantId === TENANT && auth.branchId === BRANCH &&
    auth.userId && auth.userId === session.user_id && auth.branchRole === session.role &&
    ["owner", "manager", "staff", "accountant"].includes(session.role) &&
    session.tenant_id === TENANT && session.branch_id === BRANCH &&
    session.device_code === DEVICE && runtimeDeviceCode === DEVICE);
}

export function isHuaPos118ShiftReplacementScope(
  auth: AuthContext, session: PosSessionRow | undefined, runtimeDeviceCode: string | null | undefined
): boolean {
  return isHuaPos118ShiftOpenScope(auth, session, runtimeDeviceCode) && session?.device_id === POS_DEVICE_ID;
}

export function isHuaPos118ShiftReplacementRoute(route: ResolvedPrinterRoute): boolean {
  const printer = route.printer;
  const meta = printer.metadata as Record<string, unknown> | null;
  return route.source === "assignment" && route.purpose === "shift_report" &&
    route.printerDeviceId === REPLACEMENT_PRINTER_DEVICE && route.runtimeDeviceCode === DEVICE &&
    printer.id === REPLACEMENT_PROFILE && printer.tenant_id === TENANT && printer.branch_id === BRANCH &&
    printer.enabled === true && printer.printer_role === "receipt" &&
    printer.connection_type === "BLUETOOTH_BRIDGE" && printer.paper_width_mm === 80 &&
    meta?.agent_device_code === DEVICE && meta?.transport_mode === "bluetooth" &&
    meta?.bluetooth_address === REPLACEMENT_MAC &&
    (!meta?.bluetooth_mac || meta.bluetooth_mac === REPLACEMENT_MAC) &&
    meta?.qa_only === true && meta?.auto_cut === true &&
    meta?.qa55_live_receipt_enabled === true && meta?.qa57_shift_report_enabled === true;
}

export function isHuaPos118ShiftOpenRoute(route: ResolvedPrinterRoute, allowReplacement = false): boolean {
  if (allowReplacement === true && isHuaPos118ShiftReplacementRoute(route)) return true;
  const printer = route.printer;
  const meta = printer.metadata as Record<string, unknown> | null;
  return route.source === "assignment" && route.purpose === "shift_report" &&
    route.printerDeviceId === PRINTER_DEVICE && route.runtimeDeviceCode === DEVICE &&
    printer.id === PROFILE && printer.tenant_id === TENANT && printer.branch_id === BRANCH &&
    printer.enabled === true && printer.printer_role === "receipt" &&
    printer.connection_type === "BLUETOOTH_BRIDGE" && printer.paper_width_mm === 80 &&
    meta?.agent_device_code === DEVICE;
}
