import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncPrinterDeviceInput } from "@/lib/printing/printer-device-registry";

const mocks = vi.hoisted(() => ({ from: vi.fn(), history: vi.fn(), update: vi.fn(), insert: vi.fn(), delete: vi.fn(), zones: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/pos-session-guard", () => ({ PosGuardError: class extends Error { constructor(public code: string, message: string, public status: number) { super(message); } } }));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseServiceClient: () => ({ from: mocks.from }) }));
vi.mock("@/lib/printing/printer-device-registry", () => ({ appendPrinterDeviceHistory: mocks.history }));

import { assertPilotProfileEditable, syncPilotPrinterDevice } from "@/lib/server/android-print-setup-registry";

const auth = { tenantId: "tenant", branchId: "branch", userId: "user", branchRole: "owner" as const, posDeviceCode: "PILOT" } as Parameters<typeof syncPilotPrinterDevice>[0];
const input: SyncPrinterDeviceInput = { printerProfileId: "profile", displayName: "GLPrinter", connectionMode: "bluetooth", paperWidthMm: 80, purposes: ["receipt"], runtimeDeviceCode: "PILOT", eventType: "updated" };
const validDevice = { id: "device", runtime_device_code: "PILOT", connection_mode: "bluetooth", is_active: true, printer_device_assignments: [{ purpose: "receipt", is_default: false }] };
let existing: unknown;
let zones: unknown[];
const reads: Array<{ table: string; key: string; val: unknown }> = [];
beforeEach(() => {
  vi.clearAllMocks();
  reads.length = 0;
  existing = validDevice;
  zones = [];
  mocks.from.mockImplementation((table: string) => {
    const chain = {
      select: vi.fn(() => chain),
      eq: vi.fn((key: string, val: unknown) => { reads.push({ table, key, val }); return chain; }),
      maybeSingle: vi.fn(async () => ({ data: existing, error: null })),
      limit: vi.fn(async () => ({ data: zones, error: null })),
      update: vi.fn((payload: unknown) => { mocks.update(table, payload); return chain; }),
      insert: vi.fn((payload: unknown) => { mocks.insert(table, payload); return chain; }),
      delete: vi.fn(() => { mocks.delete(table); return chain; }),
    };
    return chain;
  });
});
describe("isolated Bluetooth pilot registry", () => {
  it("uses the exact device/tenant/branch and never updates a branch kitchen default", async () => {
    await assertPilotProfileEditable(auth, input.printerProfileId);
    mocks.from.mockClear();
    await syncPilotPrinterDevice(auth, input);
    expect(mocks.from.mock.calls.map(([table]) => table)).not.toContain("kitchen_zones");
    expect(reads).toContainEqual({ table: "printer_devices", key: "tenant_id", val: "tenant" });
    expect(reads).toContainEqual({ table: "printer_devices", key: "branch_id", val: "branch" });
    expect(reads).toContainEqual({ table: "printer_devices", key: "runtime_device_code", val: "PILOT" });
    expect(mocks.update).toHaveBeenCalledWith("printer_devices", expect.objectContaining({ runtime_device_code: "PILOT", paper_width_mm: 80 }));
    expect(mocks.history).toHaveBeenCalledTimes(1);
  });
  it.each([
    { ...validDevice, runtime_device_code: "OTHER-POS" },
    { ...validDevice, connection_mode: "usb" },
    { ...validDevice, is_active: false },
    { ...validDevice, printer_device_assignments: [{ purpose: "kitchen", is_default: false }] },
    { ...validDevice, printer_device_assignments: [{ purpose: "receipt", is_default: true }] },
  ])("rejects an already protected registry row: %j", async value => {
    existing = value;
    await expect(assertPilotProfileEditable(auth, input.printerProfileId)).rejects.toMatchObject({ status: 403 });
    await expect(syncPilotPrinterDevice(auth, input)).rejects.toMatchObject({ status: 403 });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.delete).not.toHaveBeenCalled();
  });
  it("protects an existing kitchen-zone default mapping before any profile mutation", async () => {
    zones = [{ id: "zone" }];
    await expect(assertPilotProfileEditable(auth, input.printerProfileId)).rejects.toMatchObject({ status: 403 });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.delete).not.toHaveBeenCalled();
  });
  it("does not accept a kitchen assignment from the caller", async () => {
    await expect(syncPilotPrinterDevice(auth, { ...input, purposes: ["kitchen"], assignments: [{ purpose: "kitchen", zoneKey: "HOT" }] })).rejects.toMatchObject({ status: 403 });
    expect(mocks.from).not.toHaveBeenCalled();
  });
});
