import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  query: { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() },
  update: vi.fn(),
  sync: vi.fn(),
}));

vi.mock("@/lib/pos-session-guard", () => ({ PosGuardError: class extends Error {} }));
vi.mock("@/lib/supabase-admin", () => ({
  getSupabaseServiceClient: () => ({ from: mocks.from }),
}));
vi.mock("@/lib/server/android-print-setup-pilot", () => ({
  getPilotPrinterSettingsAuthContext: async () => ({
    userId: "user-test", tenantId: "tenant-test", branchId: "branch-test", branchRole: "owner", posDeviceCode: "OLD-POS",
  }),
}));
vi.mock("@/lib/server/optical-entitlement", () => ({
  requireOpticalRetailEntitlement: async () => false,
}));
vi.mock("@/lib/printing/print-service", () => ({
  createPrinterProfile: vi.fn(), deletePrinterProfile: vi.fn(), updatePrinterProfile: mocks.update,
}));
vi.mock("@/lib/server/android-print-setup-registry", () => ({
  assertPilotProfileEditable: vi.fn(), syncPilotPrinterDevice: mocks.sync,
}));
vi.mock("@/lib/printing/printer-device-registry", () => ({
  disconnectPrinterDevice: vi.fn(), getPrinterSettingsRegistry: vi.fn(), markPrinterDeviceDeleted: vi.fn(),
  reconnectPrinterDevice: vi.fn(), syncPrinterDevice: mocks.sync,
}));
vi.mock("@/lib/printing/print-api-errors", () => ({
  loggedPrintApiFail: (_message: string, error: unknown) => { throw error; },
}));

import { PATCH } from "@/app/api/backoffice/printers/devices/session-setup/route";

const fingerprint = "bluetooth:phomark:jhp-a1:glprinter";
const outputOptions = {
  android_centered_raster: true, android_thermal_compatibility: false, auto_cut: true,
  cut_mode: "full", cut_command_variant: "legacy", feed_lines_before_cut: 2,
  escpos_charset: "windows-874", escpos_code_table: 26, feed_lines: 4,
};
const existingMetadata = {
  ...outputOptions, bluetooth_name: "GLPrinter", bluetooth_address: "AA:BB:CC:DD:EE:FF",
  device_fingerprint: fingerprint, transport_mode: "bluetooth",
  agent_device_code: "OLD-POS", printer_assignments: [{ purpose: "receipt" }],
};
function request(overrides: Record<string, unknown> = {}) {
  return new Request("https://example.test/api/backoffice/printers/devices", {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      printer_id: "printer-test", printer_name: "GLPrinter", brand: "PHOMARK", model: "JHP-A1",
      connection_mode: "bluetooth", device_fingerprint: fingerprint,
      runtime_device_code: "OLD-POS", paper_width_mm: 80, purposes: ["receipt"],
      ...overrides,
    }),
  });
}

describe("legacy verified Bluetooth profile edit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.from.mockReturnValue(mocks.query);
    mocks.query.select.mockReturnValue(mocks.query);
    mocks.query.eq.mockReturnValue(mocks.query);
    mocks.query.maybeSingle.mockResolvedValue({
      data: { id: "printer-test", metadata: existingMetadata }, error: null,
    });
    mocks.update.mockResolvedValue({ id: "printer-test" });
    mocks.sync.mockResolvedValue({ id: "device-test" });
  });

  it.each([58, 80])("preserves physical output settings while selecting %i mm for the same POS", async paper => {
    const response = await PATCH(request({ paper_width_mm: paper }));
    expect(response.status).toBe(200);
    expect(mocks.query.eq).toHaveBeenCalledWith("tenant_id", "tenant-test");
    expect(mocks.query.eq).toHaveBeenCalledWith("branch_id", "branch-test");
    expect(mocks.update).toHaveBeenCalledWith(expect.anything(), "printer-test",
      expect.objectContaining({
        paper_width_mm: paper,
        metadata: expect.objectContaining({
          ...outputOptions, bluetooth_address: "AA:BB:CC:DD:EE:FF", bluetooth_name: "GLPrinter",
          device_fingerprint: fingerprint, agent_device_code: "OLD-POS", agent_device_codes: ["OLD-POS"],
          capabilities: expect.objectContaining({ paper_58: paper === 58, paper_80: paper === 80 }),
        }),
      }));
    expect(mocks.update.mock.calls[0][2].metadata.assigned_agent_ids).toBeUndefined();
    expect(mocks.sync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      paperWidthMm: paper, runtimeDeviceCode: "OLD-POS", deviceFingerprint: fingerprint,
    }));
  });

  it("rejects a different POS before any profile change", async () => {
    const response = await PATCH(request({ runtime_device_code: "ANOTHER-POS" }));
    expect(response.status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("refuses to replace any already assigned agent", async () => {
    mocks.query.maybeSingle.mockResolvedValueOnce({ data: { id: "printer-test", metadata: { ...existingMetadata, assigned_agent_ids: ["existing-agent"] } }, error: null });
    expect((await PATCH(request())).status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it.each([
    { target_runtime: "windows_native" },
    { assigned_agent_ids: ["another-agent"] },
    { windows_device_code: "ANOTHER-POS" },
  ])("rejects client-supplied routing metadata: %j", async metadata => {
    const response = await PATCH(request({ metadata }));
    expect(response.status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it.each([
    { purpose: "kitchen", zone_key: "HOT" },
    { purpose: "receipt", is_default: true },
    { purpose: "bar" },
  ])("rejects branch-wide/default assignment changes before writing: %j", async assignment => {
    expect((await PATCH(request({ assignments: [assignment] }))).status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("still refuses retargeting the legacy verified printer", async () => {
    const response = await PATCH(request({ device_fingerprint: "bluetooth:mac:11:22:33:44:55:66" }));
    expect(response.status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });
});
