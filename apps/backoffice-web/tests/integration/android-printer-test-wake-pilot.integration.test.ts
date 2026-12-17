import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wakeQueuedPilotPrinterTest } from "@/lib/printing/native-printer-test-wake";
import { POST } from "@/app/api/backoffice/printers/test/route";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(), profiles: vi.fn(), agents: vi.fn(), queue: vi.fn(), history: vi.fn(), session: vi.fn()
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ readEnv: () => undefined }));
vi.mock("@/lib/supabase-admin", () => ({ getPrimarySupabaseServiceClient: vi.fn() }));
vi.mock("@/lib/printing/printer-settings-auth", () => ({ getPrinterSettingsAuthContext: mocks.auth }));
vi.mock("@/lib/pos-session-guard", () => ({ requirePosSession: mocks.session, PosGuardError: class extends Error {} }));
vi.mock("@/lib/printing/print-agent-service", () => ({ listPrintAgents: mocks.agents }));
vi.mock("@/lib/printing/print-service", () => ({ listPrinterProfiles: mocks.profiles, queueAndProcessTestPrint: mocks.queue }));
vi.mock("@/lib/printing/printer-device-registry", () => ({ recordPrinterDeviceActionHistory: mocks.history }));
vi.mock("@/lib/printing/print-api-errors", () => ({ loggedPrintApiFail: () => Response.json({ error: "unexpected" }, { status: 400 }) }));

const auth = { tenantId: "tenant-a", branchId: "branch-a", userId: "owner-a", branchRole: "owner" };
const session = { tenant_id: "tenant-a", branch_id: "branch-a", device_id: "device-a", device_code: "POS-A", user_id: "owner-a" };
const profile = { id: "printer-a", printer_name: "GLPrinter", enabled: true, connection_type: "BLUETOOTH_BRIDGE",
  metadata: { bridge_url: "native-agent://android-pos", agent_device_code: "POS-A", agent_device_codes: ["POS-A"], queue_only: true } };
async function run() {
  const response = await POST(new Request("https://example.invalid/api/backoffice/printers/test", { method: "POST", body: JSON.stringify({ printer_id: "printer-a" }) }));
  expect(response.status).toBe(200);
  expect(mocks.queue).toHaveBeenCalledTimes(1);
  return (await response.json()).data;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CPIPOS_ANDROID_PRINT_SETUP_PILOT_SCOPE", "tenant-a:branch-a:device-a");
  mocks.auth.mockResolvedValue(auth);
  mocks.session.mockResolvedValue({ session });
  mocks.profiles.mockResolvedValue([profile]);
  mocks.agents.mockResolvedValue([{ id: "agent-a", device_code: "POS-A", status: "active", last_seen_at: new Date().toISOString() }]);
  mocks.queue.mockResolvedValue({ status: "pending" });
  mocks.history.mockResolvedValue(undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe("scoped Android printer test wake", () => {
  it("requests an immediate wake after exactly one pending test on the authorized device", async () => {
    expect((await run()).native_print_wake).toBe(true);
  });
  it("preserves disabled and unrelated tenant or branch requests without another session lookup", async () => {
    vi.stubEnv("CPIPOS_ANDROID_PRINT_SETUP_PILOT_SCOPE", "");
    expect((await run()).native_print_wake).toBeUndefined();
    expect(mocks.session).not.toHaveBeenCalled();
  });
  it("does not wake a different device in the same shop", async () => {
    mocks.session.mockResolvedValue({ session: { ...session, device_id: "device-b" } });
    expect((await run()).native_print_wake).toBeUndefined();
  });
  it("does not wake when session validation fails after queue acceptance", async () => {
    mocks.session.mockRejectedValue(new Error("session expired"));
    expect((await run()).native_print_wake).toBeUndefined();
  });
  it("does not wake a different branch scope", async () => {
    vi.stubEnv("CPIPOS_ANDROID_PRINT_SETUP_PILOT_SCOPE", "tenant-a:branch-b:device-a");
    expect((await run()).native_print_wake).toBeUndefined();
    expect(mocks.session).not.toHaveBeenCalled();
  });
  it("does not wake a multiple-device route", async () => {
    mocks.profiles.mockResolvedValue([{ ...profile, metadata: { ...profile.metadata, agent_device_codes: ["POS-A", "POS-B"] } }]);
    expect((await run()).native_print_wake).toBeUndefined();
  });
  it("does not wake a Windows USB profile", async () => {
    mocks.profiles.mockResolvedValue([{ ...profile, connection_type: "LOCAL_BRIDGE", metadata: { ...profile.metadata, bridge_url: "native-agent://windows-pos" } }]);
    expect((await run()).native_print_wake).toBeUndefined();
    expect(mocks.session).not.toHaveBeenCalled();
  });
  it("does not wake an already completed or failed job", async () => {
    mocks.queue.mockResolvedValue({ status: "printed" });
    expect((await run()).native_print_wake).toBeUndefined();
  });
  it("calls the native bridge once for the allowed pending response, and never for other responses", () => {
    const notifyPrintQueued = vi.fn();
    vi.stubGlobal("window", { CpiposPrint: { notifyPrintQueued } });
    wakeQueuedPilotPrinterTest({ native_print_wake: true, job: { status: "pending" } });
    wakeQueuedPilotPrinterTest({ job: { status: "pending" } });
    wakeQueuedPilotPrinterTest({ native_print_wake: true, job: { status: "failed" } });
    wakeQueuedPilotPrinterTest({ native_print_wake: true, job: { status: "printed" } });
    expect(notifyPrintQueued).toHaveBeenCalledTimes(1);
  });
  it("tolerates absent or failing bridge without resubmitting", () => {
    vi.stubGlobal("window", {});
    expect(() => wakeQueuedPilotPrinterTest({ native_print_wake: true, job: { status: "pending" } })).not.toThrow();
    const notifyPrintQueued = vi.fn(() => { throw new Error("bridge unavailable"); });
    vi.stubGlobal("window", { CpiposPrint: { notifyPrintQueued } });
    expect(() => wakeQueuedPilotPrinterTest({ native_print_wake: true, job: { status: "pending" } })).not.toThrow();
    expect(notifyPrintQueued).toHaveBeenCalledTimes(1);
  });
});
