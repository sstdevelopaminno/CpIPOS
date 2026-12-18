import type { AuthContext } from "@/lib/auth-context";
import type { PosSessionRow } from "@/lib/pos-session-guard";
import type { ResolvedPrinterRoute } from "./printer-routing-service";

// Private customer pilot; no entitlement or routing changes for any other scope.
const TENANT = "81c69db0-930a-4312-9319-80fcf61b4449";
const BRANCH = "98845064-c288-42ad-bf7c-80185e40c90b";
const DEVICE = "POS-118";
const PROFILE = "684da171-58d4-40b8-a298-74bc14676693";
const PRINTER_DEVICE = "9deffcdf-a4a6-4f9d-b2aa-6a335a4ec5dc";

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

export function isHuaPos118ShiftOpenRoute(route: ResolvedPrinterRoute): boolean {
  const printer = route.printer;
  const meta = printer.metadata as Record<string, unknown> | null;
  return route.source === "assignment" && route.purpose === "shift_report" &&
    route.printerDeviceId === PRINTER_DEVICE && route.runtimeDeviceCode === DEVICE &&
    printer.id === PROFILE && printer.tenant_id === TENANT && printer.branch_id === BRANCH &&
    printer.enabled === true && printer.printer_role === "receipt" &&
    printer.connection_type === "BLUETOOTH_BRIDGE" && printer.paper_width_mm === 80 &&
    meta?.agent_device_code === DEVICE;
}
