import { beforeEach, describe, expect, it, vi } from "vitest";
import { POS118_CHOICE_SCOPE } from "@/lib/pos/pos118-existing-choice";
import { getRoutedSupabaseServiceClient, invalidateTenantDataRouteCache } from "@/lib/tenant-data-router";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  cookies: vi.fn(async () => ({ get: () => undefined }))
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: mocks.from, rpc: mocks.rpc })
}));
vi.mock("next/headers", () => ({ cookies: mocks.cookies }));
vi.mock("@/lib/env", () => ({ readRequiredEnv: () => "synthetic-test-only" }));

const scope = { tenant_id: POS118_CHOICE_SCOPE.tenant_id, branch_id: POS118_CHOICE_SCOPE.branch_id };
const foreignTenant = "00000000-0000-4000-8000-000000000011";
const foreignBranch = "00000000-0000-4000-8000-000000000012";
const params = { p_qr_session_id: "00000000-0000-4000-8000-000000000013", p_request_id: "synthetic", p_items: [], p_note: null };
let route: { tenant_id: string; branch_id: string | null } | null;
let home: "primary" | "trial" | "archive";
let routeError: { message: string } | null;
let filters: Array<[string, string, unknown]>;

beforeEach(() => {
  vi.clearAllMocks();
  invalidateTenantDataRouteCache();
  route = { ...scope };
  home = "primary";
  routeError = null;
  filters = [];
  mocks.rpc.mockResolvedValue({ data: [{ submission_id: "synthetic" }], error: null });
  mocks.from.mockImplementation((table: string) => {
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn()
    };
    query.select.mockReturnValue(query);
    query.eq.mockImplementation((field: string, value: unknown) => {
      filters.push([table, field, value]);
      return query;
    });
    query.maybeSingle.mockImplementation(async () => {
      if (table === "tenant_data_object_routes") return { data: route, error: routeError };
      if (table === "tenant_data_lifecycle") return { data: { data_home: home, lifecycle_status: "active" }, error: null };
      throw new Error("Unexpected table " + table);
    });
    return query;
  });
});

const submit = async (override: Record<string, unknown> = {}) =>
  await getRoutedSupabaseServiceClient().rpc("pos118_submit_qr_portions_tx", { ...params, ...override });

describe("POS118 customer QR real routed-client boundary (no cashier cookie)", () => {
  it("uses the QR registry and lifecycle to invoke the exact RPC with unchanged parameters", async () => {
    expect(await submit()).toEqual({ data: [{ submission_id: "synthetic" }], error: null });
    expect(filters).toContainEqual(["tenant_data_object_routes", "object_type", "table_qr_sessions"]);
    expect(filters).toContainEqual(["tenant_data_object_routes", "object_id", params.p_qr_session_id]);
    expect(filters).toContainEqual(["tenant_data_lifecycle", "tenant_id", scope.tenant_id]);
    expect(mocks.cookies).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("pos118_submit_qr_portions_tx", params);
  });

  it.each([
    ["missing object registry", null],
    ["other tenant", { tenant_id: foreignTenant, branch_id: scope.branch_id }],
    ["other branch", { tenant_id: scope.tenant_id, branch_id: foreignBranch }],
    ["unscoped branch", { tenant_id: scope.tenant_id, branch_id: null }]
  ] as const)("fails closed for %s without falling back to a cashier cookie", async (_label, candidate) => {
    route = candidate;
    await expect(submit()).rejects.toMatchObject({ code: "tenant_data_route_unresolved" });
    expect(mocks.cookies).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("does not accept a forged scope instead of the QR registry", async () => {
    await expect(submit({ p_tenant_id: foreignTenant })).rejects.toMatchObject({ code: "tenant_data_route_unresolved" });
    await expect(submit({ p_branch_id: foreignBranch })).rejects.toMatchObject({ code: "tenant_data_route_unresolved" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("fails closed if the QR route lookup errors", async () => {
    routeError = { message: "synthetic unavailable" };
    await expect(submit()).rejects.toMatchObject({ code: "object_route_lookup_failed" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(["trial", "archive"] as const)("honors the %s lifecycle instead of falling back to primary", async candidate => {
    home = candidate;
    await expect(submit()).rejects.toMatchObject({ code: candidate === "trial" ? "trial_data_routing_disabled" : "tenant_data_archived" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("keeps anonymous legacy QR routing for a different tenant unchanged", async () => {
    route = { tenant_id: foreignTenant, branch_id: foreignBranch };
    await getRoutedSupabaseServiceClient().rpc("submit_table_qr_order_tx", params);
    expect(filters).toContainEqual(["tenant_data_lifecycle", "tenant_id", foreignTenant]);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("submit_table_qr_order_tx", params);
    expect(mocks.cookies).not.toHaveBeenCalled();
  });
});
