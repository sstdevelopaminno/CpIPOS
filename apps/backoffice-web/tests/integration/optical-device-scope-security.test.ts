import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  flow: vi.fn(),
  employee: vi.fn(),
  access: vi.fn(),
  createSession: vi.fn(),
  occupancy: vi.fn()
}));
vi.mock("next/headers", () => ({ cookies: async () => ({}) }));
vi.mock("@/lib/supabase-admin", () => ({
  getSupabaseServiceClient: () => ({ from: mocks.from })
}));
vi.mock("@/lib/server/pre-entry-state", () => ({
  readPreEntryFlowState: mocks.flow,
  hasFlowStage: () => true,
  clearPreEntryFlowState: vi.fn()
}));
vi.mock("@/lib/server/pre-entry-auth", () => ({
  resolveEmployeeByUserId: mocks.employee,
  hasPermission: (permissions: string[], permission: string) => permissions.includes(permission)
}));
vi.mock("@/lib/server/pos-entry-access-service", () => ({
  evaluatePosEntryAccess: mocks.access,
  PosFeatureLookupUnavailable: class extends Error {}
}));
vi.mock("@/lib/server/optical-terminal-occupancy", () => ({
  readOpticalTerminalOccupancyContext: mocks.occupancy
}));
vi.mock("@/lib/server/pos-session", () => ({
  createPosSession: mocks.createSession,
  createSessionHandoffToken: vi.fn(),
  resolvePosRedirectTarget: vi.fn(),
  resolveSessionCookieConfig: vi.fn()
}));
vi.mock("@/lib/server/login-context", () => ({ consumeLoginContext: vi.fn() }));
vi.mock("@/lib/server/audit-log", () => ({
  getRequestMeta: () => ({ ipAddress: null, userAgent: null }),
  writeAuditLog: vi.fn(),
  writeLoginAttempt: vi.fn()
}));

import { POST } from "@/app/api/auth/devices/select/select-handler";

const tenantId = "fixture-tenant";
const branchId = "fixture-branch";
const userId = "fixture-staff";
const device = { id: "fixture-device", device_code: "POS-001", device_name: "POS", status: "active", metadata: null };
const request = () => new Request("https://example.invalid/api/auth/devices/select", {
  method: "POST",
  body: JSON.stringify({ device_code: "POS-001", force_override: true })
});

function query(result: unknown) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue(result)
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  return builder;
}

describe("Optical device authorization rejects before any occupancy or session write", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.flow.mockReturnValue({ stage: "employee_verified", tenantId, branchId, userId, userRole: "staff", permissions: ["pos.sales.access"] });
    mocks.employee.mockResolvedValue({ userId, role: "staff", permissions: ["pos.sales.access"] });
    mocks.access.mockResolvedValue({ allowed: true });
  });

  const cases = [
    { name: "scope permission error", assignment: { data: null, error: { code: "42501", message: "permission denied for table pos_user_device_scopes" } }, status: 503 },
    { name: "missing relation", assignment: { data: null, error: { code: "42P01", message: "relation does not exist" } }, status: 503 },
    { name: "orphaned single-device assignment", assignment: { data: { scope_mode: "single_device", device_id: null }, error: null }, status: 403 },
    { name: "different single-device assignment", assignment: { data: { scope_mode: "single_device", device_id: "other-device" }, error: null }, status: 403 },
    { name: "invalid scope mode", assignment: { data: { scope_mode: "invalid", device_id: "fixture-device" }, error: null }, status: 403 }
  ];
  for (const scenario of cases) {
    it(scenario.name, async () => {
      const scope = query(scenario.assignment);
      const terminal = query({ data: device, error: null });
      mocks.from.mockImplementation((table: string) => {
        if (table === "branch_devices") return terminal;
        if (table === "pos_user_device_scopes") return scope;
        throw new Error("Unexpected access to " + table);
      });
      const response = await POST(request());
      expect(response.status).toBe(scenario.status);
      expect(scope.eq.mock.calls).toEqual([["tenant_id", tenantId], ["branch_id", branchId], ["user_id", userId]]);
      expect(terminal.eq.mock.calls).toEqual([["tenant_id", tenantId], ["branch_id", branchId], ["device_code", "POS-001"]]);
      expect(mocks.from.mock.calls.map(call => call[0])).toEqual(["branch_devices","pos_user_device_scopes"]);
      expect(mocks.occupancy).not.toHaveBeenCalled();
      expect(mocks.createSession).not.toHaveBeenCalled();
    });
  }

  it("rejects direct access to an archived terminal even when force_override is requested", async () => {
    mocks.from.mockReturnValue(query({ data: { ...device, metadata: { it_cashier_archived_at: "2026-12-01" } }, error: null }));
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(mocks.from.mock.calls.map(call => call[0])).toEqual(["branch_devices"]);
    expect(mocks.createSession).not.toHaveBeenCalled();
  });
});
