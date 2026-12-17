import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/android-pos/print-agent/session-bootstrap/route";

const mocks = vi.hoisted(() => ({
  requirePosSession: vi.fn(),
  getPrimarySupabaseServiceClient: vi.fn()
}));
vi.mock("@/lib/pos-session-guard", () => ({
  requirePosSession: mocks.requirePosSession,
  PosGuardError: class PosGuardError extends Error {
    constructor(public code: string, message: string, public status: number) { super(message); }
  }
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/printing/printer-settings-auth", () => ({ getPrinterSettingsAuthContext: vi.fn() }));
vi.mock("@/lib/supabase-admin", () => ({
  getPrimarySupabaseServiceClient: mocks.getPrimarySupabaseServiceClient
}));

const installId = "11111111-2222-4333-8444-555555555555";
const otherInstall = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
type Row = Record<string, unknown>;
let devices: Row[];
let agents: Row[];
let writes: Array<{ table: string; row: Row }>;
let beforeAgentUpdate: (() => void) | null;
let beforeDeviceUpdate: (() => void) | null;
let insertConflict: boolean;

function device(overrides: Row = {}): Row {
  return {
    id: "d1", tenant_id: "t1", branch_id: "b1", device_code: "POS-01",
    device_name: "Counter", device_type: "pos_terminal", status: "active",
    is_active: true, is_locked: false, metadata: {}, updated_at: "revision-1",
    ...overrides
  };
}
function request(appVersion = "1.0.34") {
  return new Request("https://pos.example.invalid/api/android-pos/print-agent/session-bootstrap", {
    method: "POST", headers: {
      "x-cpipos-android-pos": "true", "x-cpipos-install-id": installId,
      "x-cpipos-app-version": appVersion, "x-cpipos-print-bootstrap": "pos-session-v1"
    }
  });
}
class Query {
  private predicates: Array<(row: Row) => boolean> = [];
  private operation: "select" | "update" | "insert" = "select";
  private payload: Row = {};
  constructor(private table: string) {}
  select() { return this; }
  eq(key: string, value: unknown) { this.predicates.push(row => row[key] === value); return this; }
  neq(key: string, value: unknown) { this.predicates.push(row => row[key] !== value); return this; }
  is(key: string, value: null) { this.predicates.push(row => row[key] === value); return this; }
  contains(key: string, entries: Row) {
    this.predicates.push(row => Object.entries(entries).every(([k, v]) => (row[key] as Row | null)?.[k] === v));
    return this;
  }
  order() { return this; }
  limit() { return this; }
  insert(payload: Row) { this.operation = "insert"; this.payload = payload; return this; }
  update(payload: Row) { this.operation = "update"; this.payload = payload; return this; }
  private execute() {
    const table = this.table === "branch_devices" ? devices : agents;
    if (this.operation === "insert") {
      const row = { id: "agent-new", ...this.payload };
      table.push(row); writes.push({ table: this.table, row: { ...row } });
      return [row];
    }
    if (this.table === "branch_devices" && this.operation === "update") {
      const hook = beforeDeviceUpdate;
      beforeDeviceUpdate = null;
      hook?.();
    }
    if (this.table === "print_agents" && this.operation === "update") {
      const hook = beforeAgentUpdate;
      beforeAgentUpdate = null;
      hook?.();
    }
    const matches = table.filter(row => this.predicates.every(predicate => predicate(row)));
    if (this.operation === "update") {
      matches.forEach(row => { Object.assign(row, this.payload); writes.push({ table: this.table, row: { ...row } }); });
    }
    return matches;
  }
  async maybeSingle<T>() {
    if (this.table === "print_agents" && this.operation === "insert" && insertConflict) {
      return { data: null, error: { code: "23505", message: "duplicate key value" } };
    }
    const rows = this.execute();
    return rows.length > 1 ? { data: null, error: { message: "multiple rows" } } : { data: (rows[0] ?? null) as T | null, error: null };
  }
  async single<T>() { return this.maybeSingle<T>(); }
  async returns<T>() { return { data: this.execute() as unknown as T, error: null }; }
  then(resolve: (result: { data: Row[]; error: null }) => void) { resolve({ data: this.execute(), error: null }); }
}

afterEach(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.stubEnv("CPIPOS_ANDROID_PRINT_SETUP_PILOT_SCOPE", "t1:b1:d1");
  devices = [device()];
  agents = [];
  writes = [];
  beforeAgentUpdate = null;
  beforeDeviceUpdate = null;
  insertConflict = false;
  mocks.requirePosSession.mockReset();
  mocks.requirePosSession.mockResolvedValue({ session: { tenant_id: "t1", branch_id: "b1", device_id: "d1" } });
  mocks.getPrimarySupabaseServiceClient.mockReturnValue({ from: (table: string) => new Query(table) });
});

describe("Android POS session-bound print bootstrap", () => {
  it.each(["", "t1:b1:*", "t1:b1:d2", "t2:b1:d1", "t1:b2:d1"])("rejects a non-pilot scope before touching the registry: %s", async configured => {
    vi.stubEnv("CPIPOS_ANDROID_PRINT_SETUP_PILOT_SCOPE", configured);
    expect((await POST(request())).status).toBe(403);
    expect(writes).toHaveLength(0);
  });
  it.each(["1.0.35","1.0.36"])("rejects private %s on any other scoped POS before touching registry", async version => {
    expect((await POST(request(version))).status).toBe(403);
    expect(writes).toHaveLength(0);
  });
  it.each(["1.0.35","1.0.36"])("accepts private %s only for the exact already-bound POS-118 installation", async version => {
    const tenant_id = "81c69db0-930a-4312-9319-80fcf61b4449";
    const branch_id = "98845064-c288-42ad-bf7c-80185e40c90b";
    const device_id = "03af6b52-18e3-4a55-a480-8d10ba51d354";
    vi.stubEnv("CPIPOS_ANDROID_PRINT_SETUP_PILOT_SCOPE", [tenant_id,branch_id,device_id].join(":"));
    mocks.requirePosSession.mockResolvedValue({session:{tenant_id,branch_id,device_id}});
    devices=[device({id:device_id,tenant_id,branch_id,device_code:"POS-118"})];
    expect((await POST(request(version))).status).toBe(409);
    expect(writes).toHaveLength(0);
    devices[0].metadata={native_pos_install_id:otherInstall};
    expect((await POST(request(version))).status).toBe(409);
    expect(writes).toHaveLength(0);
    devices[0].metadata={native_pos_install_id:installId};
    vi.stubEnv("CPIPOS_ANDROID_PRINT_SETUP_PILOT_SCOPE", "");
    expect((await POST(request(version))).status).toBe(403);
    expect(writes).toHaveLength(0);
    vi.stubEnv("CPIPOS_ANDROID_PRINT_SETUP_PILOT_SCOPE", [tenant_id,branch_id,device_id].join(":"));
    expect((await POST(request(version))).status).toBe(200);
    expect(agents[0]).toMatchObject({device_id,tenant_id,branch_id,app_version:version});
    expect(devices[0].metadata).toMatchObject({native_pos_install_id:installId});
  });
  it("rejects unknown 1.0.37 before touching registry", async () => {
    expect((await POST(request("1.0.37"))).status).toBe(401);
    expect(writes).toHaveLength(0);
  });
  it("does not fall back to legacy bootstrap without the new capability header", async () => {
    const oldClient = new Request("https://pos.example.invalid/api/android-pos/print-agent/session-bootstrap", {
      method: "POST", headers: { "x-cpipos-android-pos": "true", "x-cpipos-install-id": installId }
    });
    expect((await POST(oldClient)).status).toBe(401);
    expect(writes).toHaveLength(0);
  });
  it("rejects missing or invalid authenticated sessions before touching the registry", async () => {
    const { PosGuardError } = await import("@/lib/pos-session-guard");
    mocks.requirePosSession.mockRejectedValueOnce(new PosGuardError("missing_pos_session", "POS session required", 401));
    expect((await POST(request())).status).toBe(401);
    expect(writes).toHaveLength(0);
  });
  it("blocks sessions not assigned to an actual POS device", async () => {
    mocks.requirePosSession.mockResolvedValueOnce({ session: { tenant_id: "t1", branch_id: "b1", device_id: null } });
    expect((await POST(request())).status).toBe(403);
    expect(writes).toHaveLength(0);
  });
  it.each([
    { tenant_id: "another-tenant" },
    { branch_id: "another-branch" },
    { is_locked: true },
    { is_active: false },
    { status: "blocked" },
    { device_type: "mobile_scanner" }
  ])("rejects out-of-scope or unavailable stand: %j", async (override) => {
    devices = [device(override)];
    expect((await POST(request())).status).toBe(403);
    expect(writes).toHaveLength(0);
  });
  it("rejects replacement of an existing MDM or native installation binding", async () => {
    for (const key of ["android_mdm_install_id", "native_pos_install_id"]) {
      devices = [device({ metadata: { [key]: otherInstall } })];
      expect((await POST(request())).status).toBe(409);
    }
    expect(writes).toHaveLength(0);
  });
  it("rejects an installation already bound in another branch or tenant", async () => {
    devices.push(device({ id: "d2", tenant_id: "t2", branch_id: "b2", metadata: { native_pos_install_id: installId } }));
    expect((await POST(request())).status).toBe(409);
    expect(writes).toHaveLength(0);
  });
  it.each(["native_pos_install_id", "android_mdm_install_id"])(
    "does not issue an agent key if another POS binds the install during registration: %s", async (key) => {
      beforeDeviceUpdate = () => {
        devices.push(device({ id: "d2", tenant_id: "t2", branch_id: "b2", metadata: { [key]: installId } }));
      };
      const result = await POST(request());
      expect(result.status).toBe(409);
      expect(agents).toHaveLength(0);
      expect(devices[0].metadata).toEqual({});
      expect(devices[1].metadata).toEqual({ [key]: installId });
    }
  );
  it("preserves a concurrent administrative metadata update during conflict cleanup", async () => {
    beforeDeviceUpdate = () => {
      devices.push(device({ id: "d2", tenant_id: "t2", branch_id: "b2", metadata: { native_pos_install_id: installId } }));
      beforeDeviceUpdate = () => {
        devices[0].metadata = { native_pos_install_id: installId, admin_note: "newer" };
        devices[0].updated_at = "revision-newer";
      };
    };
    expect((await POST(request())).status).toBe(409);
    expect(agents).toHaveLength(0);
    expect(devices[0].metadata).toMatchObject({ admin_note: "newer" });
  });
  it("provisions exactly the session device without creating MDM authority or rotating Windows/browser keys", async () => {
    agents.push({ id: "windows", tenant_id: "t1", branch_id: "b1", device_code: "POS-01", device_id: "d1", agent_name: "Windows Native POS · Counter", status: "active", api_key_hash: "windows-original", metadata: { runtime: "windows_native_print_agent_v1" } });
    agents.push({ id: "browser", tenant_id: "t1", branch_id: "b1", device_code: "POS-01", device_id: "d1", agent_name: "Browser Agent", status: "active", api_key_hash: "browser-original", metadata: {} });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = await response.json();
    expect(body.data.agent).toMatchObject({ tenant_id: "t1", branch_id: "b1", device_id: "d1" });
    expect(body.data.agent_key).toMatch(/^cpi_pa_/);
    expect(agents[2].api_key_hash).toBe(createHash("sha256").update(body.data.agent_key).digest("hex"));
    expect(devices[0].metadata).toMatchObject({ native_pos_install_id: installId, android_print_agent_id: "agent-new" });
    expect(devices[0].metadata).not.toHaveProperty("android_mdm_install_id");
    expect(agents[0].api_key_hash).toBe("windows-original");
    expect(agents[1].api_key_hash).toBe("browser-original");
    expect(writes.every(write => ["branch_devices", "print_agents"].includes(write.table))).toBe(true);
  });
  it.each([{ status: "inactive" }, { status: "blocked" }, { device_id: "other-device" }])(
    "does not rotate or reactivate an agent changed concurrently: %j", async (change) => {
      devices[0].metadata = { native_pos_install_id: installId };
      agents.push({ id: "android", tenant_id: "t1", branch_id: "b1", device_code: "POS-01", device_id: "d1", agent_name: "Android POS · Counter", status: "active", api_key_hash: "old", metadata: { source: "android_pos_native_print_agent", session_bootstrap_pilot: true } });
      beforeAgentUpdate = () => Object.assign(agents[0], change);
      expect((await POST(request())).status).toBe(409);
      expect(agents[0].api_key_hash).toBe("old");
      expect(agents[0]).toMatchObject(change);
      expect(writes).toHaveLength(0);
    }
  );
  it("preserves an existing Android key not created by this pilot", async () => {
    devices[0].metadata = { native_pos_install_id: installId };
    agents.push({ id: "existing-android", tenant_id: "t1", branch_id: "b1", device_code: "POS-01", device_id: "d1", agent_name: "Android POS · Counter", status: "active", api_key_hash: "original-android-key", metadata: { source: "android_pos_native_print_agent" } });
    expect((await POST(request())).status).toBe(409);
    expect(agents[0].api_key_hash).toBe("original-android-key");
    expect(writes).toHaveLength(0);
  });
  it("returns a conflict instead of invalidating the key of a concurrent insert winner", async () => {
    devices[0].metadata = { native_pos_install_id: installId };
    insertConflict = true;
    expect((await POST(request())).status).toBe(409);
    expect(writes).toHaveLength(0);
  });
  it("does not reactivate an administratively inactive Android agent", async () => {
    devices[0].metadata = { native_pos_install_id: installId };
    agents.push({ id: "android", tenant_id: "t1", branch_id: "b1", device_code: "POS-01", device_id: "d1", agent_name: "Android POS · Counter", status: "inactive", api_key_hash: "old", metadata: { source: "android_pos_native_print_agent" } });
    expect((await POST(request())).status).toBe(403);
    expect(agents[0].api_key_hash).toBe("old");
    expect(writes).toHaveLength(0);
  });
});
