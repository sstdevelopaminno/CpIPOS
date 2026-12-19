import { describe, expect, it } from "vitest";
import { isHuaPos118ShiftOpenScope, isHuaPos118ShiftOpenRoute } from "../../src/lib/printing/hua-pos118-shift-open-scope";
import type { AuthContext } from "../../src/lib/auth-context";
import type { PosSessionRow } from "../../src/lib/pos-session-guard";
import type { ResolvedPrinterRoute } from "../../src/lib/printing/printer-routing-service";

const tenant = "81c69db0-930a-4312-9319-80fcf61b4449";
const branch = "98845064-c288-42ad-bf7c-80185e40c90b";
const auth: AuthContext = { userId:"user", platformRole:"tenant_user", tenantId:tenant, branchId:branch, branchRole:"owner" };
const session: PosSessionRow = { id:"session", tenant_id:tenant, branch_id:branch, user_id:"user", role:"owner", device_id:"device", device_code:"POS-118", shift_id:null, status:"active", expires_at:"2099-01-01" };
const route = {
  source:"assignment", purpose:"shift_report", printerDeviceId:"9deffcdf-a4a6-4f9d-b2aa-6a335a4ec5dc", runtimeDeviceCode:"POS-118",
  printer:{id:"684da171-58d4-40b8-a298-74bc14676693",tenant_id:tenant,branch_id:branch,enabled:true,printer_role:"receipt",connection_type:"BLUETOOTH_BRIDGE",paper_width_mm:80,metadata:{agent_device_code:"POS-118"}}
} as ResolvedPrinterRoute;
describe("Hua opening shift private pilot", () => {
  it("accepts only authenticated POS-118 on the enrolled branch", () => {
    expect(isHuaPos118ShiftOpenScope(auth,session,"POS-118")).toBe(true);
    for (const patch of [{tenantId:"other"},{branchId:"other"},{userId:"other"},{branchRole:"staff" as const},{platformRole:"it_admin" as const}]) {
      expect(isHuaPos118ShiftOpenScope({...auth,...patch},session,"POS-118")).toBe(false);
    }
    for (const patch of [{tenant_id:"other"},{branch_id:"other"},{user_id:"other"},{role:"staff"},{device_id:null},{device_code:"POS-119"},{status:"revoked" as const}]) {
      expect(isHuaPos118ShiftOpenScope(auth,{...session,...patch},"POS-118")).toBe(false);
    }
    expect(isHuaPos118ShiftOpenScope(auth,session,"POS-119")).toBe(false);
    expect(isHuaPos118ShiftOpenScope(auth,undefined,"POS-118")).toBe(false);
  });
  it("accepts only the explicit GLPrinter shift-report assignment", () => {
    expect(isHuaPos118ShiftOpenRoute(route)).toBe(true);
    for (const patch of [{source:"legacy_role" as const},{purpose:"receipt" as const},{printerDeviceId:"other"},{runtimeDeviceCode:null}]) {
      expect(isHuaPos118ShiftOpenRoute({...route,...patch})).toBe(false);
    }
    for (const patch of [{id:"other"},{tenant_id:"other"},{branch_id:"other"},{enabled:false},{paper_width_mm:58},{metadata:{agent_device_code:"other"}}]) {
      expect(isHuaPos118ShiftOpenRoute({...route,printer:{...route.printer,...patch}} as ResolvedPrinterRoute)).toBe(false);
    }
  });
});
