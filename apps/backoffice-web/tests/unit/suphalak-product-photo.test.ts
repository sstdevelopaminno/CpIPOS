import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { PosSessionScope } from "@/lib/pos-session-guard";
import { isSuphalakBranch002PhotoScope, requiresSuphalakDelegatedPhotoCheck, SUPHALAK_PHOTO_TENANT, SUPHALAK_PHOTO_SOURCE_001, SUPHALAK_PHOTO_TARGET_002 } from "@/lib/retail-wholesale/suphalak-product-photo-scope";

const mocks = vi.hoisted(() => ({
  feature: vi.fn(), target: vi.fn(), mode: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), membership: vi.fn(), membershipEq: vi.fn(), permission: vi.fn()
}));
vi.mock("@/lib/feature-gate", () => ({ hasBranchFeature: mocks.feature }));
vi.mock("@/lib/retail-wholesale/catalog-branch-scope", () => ({ catalogTargetAllowed: mocks.target }));
vi.mock("@/lib/server/custom-stock-ui-policy", () => ({ getCustomPosStockUiMode: mocks.mode }));
vi.mock("@/lib/supabase-admin", () => ({ getPrimarySupabaseServiceClient: () => ({ from: mocks.from }) }));
vi.mock("@/lib/pos-session-guard", () => ({
  PosGuardError: class extends Error { constructor(public code: string, message: string, public status: number) { super(message); } },
  requirePermission: mocks.permission
}));
import { assertSuphalakDelegatedPhotoUpload } from "@/lib/server/suphalak-product-photo-guard";

const owner = { tenantId: SUPHALAK_PHOTO_TENANT, branchId: SUPHALAK_PHOTO_SOURCE_001, userId: "owner-id", branchRole: "owner" };
const target = SUPHALAK_PHOTO_TARGET_002;
function session(patch: Partial<typeof owner> = {}): PosSessionScope {
  const s = { ...owner, ...patch };
  return { session: { tenant_id: s.tenantId, branch_id: s.branchId, user_id: s.userId, role: s.branchRole }, permissions: ["inventory:view"] } as unknown as PosSessionScope;
}
const request = (origin = "https://pos.example") => new Request("https://pos.example/api/pos/product-media/test", { method: "POST", headers: { origin } });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("RW_CATALOG_ENABLED", "true");
  mocks.mode.mockResolvedValue("retail_wholesale");
  mocks.feature.mockResolvedValue(true);
  mocks.target.mockResolvedValue(true);
  mocks.from.mockImplementation((table: string) => table === "user_branch_roles" ? { select: () => ({ eq: mocks.membershipEq }) } : { select: mocks.select });
  mocks.membershipEq.mockReturnValue({ eq: mocks.membershipEq, maybeSingle: mocks.membership });
  mocks.membership.mockResolvedValue({ data: { role: "owner" }, error: null });
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ eq: mocks.eq, maybeSingle: mocks.maybeSingle });
  mocks.maybeSingle.mockResolvedValue({ data: { stage: "readiness", catalog_enabled: true }, error: null });
});
afterEach(() => { vi.unstubAllEnvs(); });
describe("Suphalak owner product photo scope", () => {
  it("allows the exact target from either approved source only", () => {
    expect(isSuphalakBranch002PhotoScope(owner, target)).toBe(true);
    expect(isSuphalakBranch002PhotoScope({ ...owner, branchId: target }, target)).toBe(true);
    for (const patch of [{ tenantId: "other" }, { branchRole: "manager" }, { branchRole: "staff" }, { branchId: "other" }, { userId: "" }]) {
      expect(isSuphalakBranch002PhotoScope({ ...owner, ...patch }, target)).toBe(false);
    }
    expect(isSuphalakBranch002PhotoScope(owner, SUPHALAK_PHOTO_SOURCE_001)).toBe(false);
    expect(requiresSuphalakDelegatedPhotoCheck(owner, target)).toBe(true);
  });
  it("revalidates the source, target, tenant feature and release before delegated upload", async () => {
    await expect(assertSuphalakDelegatedPhotoUpload(session(), target, request())).resolves.toBeUndefined();
    expect(mocks.permission).toHaveBeenCalledWith(session(), "inventory:view");
    expect(mocks.feature).toHaveBeenCalledWith(owner.tenantId, owner.branchId, "stock_management");
    expect(mocks.target).toHaveBeenCalledWith(owner, target);
    expect(mocks.from).toHaveBeenCalledWith("user_branch_roles");
    expect(mocks.membershipEq).toHaveBeenCalledWith("tenant_id", owner.tenantId);
    expect(mocks.membershipEq).toHaveBeenCalledWith("branch_id", owner.branchId);
    expect(mocks.membershipEq).toHaveBeenCalledWith("user_id", owner.userId);
    expect(mocks.from).toHaveBeenCalledWith("rw_live_branch_release");
    expect(mocks.eq).toHaveBeenCalledWith("tenant_id", owner.tenantId);
    expect(mocks.eq).toHaveBeenCalledWith("branch_id", target);
  });
  it("rejects unauthorized source, non-owner and wrong origin before DB access", async () => {
    for (const patch of [{ branchRole: "manager" }, { branchRole: "staff" }, { branchId: "other" }, { userId: "" }]) {
      await expect(assertSuphalakDelegatedPhotoUpload(session(patch), target, request())).rejects.toMatchObject({ status: 403 });
    }
    await expect(assertSuphalakDelegatedPhotoUpload(session(), target, request("https://other.example"))).rejects.toMatchObject({ status: 403 });
    expect(mocks.target).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("rejects stale cached owner sessions after source owner downgrade or membership lookup failure", async () => {
    mocks.membership.mockResolvedValueOnce({ data: { role: "manager" }, error: null });
    await expect(assertSuphalakDelegatedPhotoUpload(session(), target, request())).rejects.toMatchObject({ status: 403 });
    mocks.membership.mockResolvedValueOnce({ data: null, error: { message: "unavailable" } });
    await expect(assertSuphalakDelegatedPhotoUpload(session(), target, request())).rejects.toMatchObject({ status: 403 });
    expect(mocks.target).not.toHaveBeenCalled();
  });
  it("fails closed for disabled target/source, missing authorization or invalid feature/catalog release", async () => {
    mocks.mode.mockResolvedValueOnce("legacy");
    await expect(assertSuphalakDelegatedPhotoUpload(session(), target, request())).rejects.toMatchObject({ status: 403 });
    mocks.feature.mockResolvedValueOnce(false);
    await expect(assertSuphalakDelegatedPhotoUpload(session(), target, request())).rejects.toMatchObject({ status: 403 });
    mocks.target.mockResolvedValueOnce(false);
    await expect(assertSuphalakDelegatedPhotoUpload(session(), target, request())).rejects.toMatchObject({ status: 403 });
    mocks.maybeSingle.mockResolvedValueOnce({ data: { stage: "readiness", catalog_enabled: false }, error: null });
    await expect(assertSuphalakDelegatedPhotoUpload(session(), target, request())).rejects.toMatchObject({ status: 403 });
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "unavailable" } });
    await expect(assertSuphalakDelegatedPhotoUpload(session(), target, request())).rejects.toMatchObject({ status: 403 });
    vi.stubEnv("RW_CATALOG_ENABLED", "false");
    await expect(assertSuphalakDelegatedPhotoUpload(session(), target, request())).rejects.toMatchObject({ status: 403 });
  });
  it("leaves same-branch and unrelated flows on original authorization", async () => {
    await assertSuphalakDelegatedPhotoUpload(session({ branchId: target }), target, request());
    await assertSuphalakDelegatedPhotoUpload(session({ tenantId: "other" }), target, request());
    await assertSuphalakDelegatedPhotoUpload(session(), owner.branchId, request());
    expect(mocks.permission).not.toHaveBeenCalled();
    expect(mocks.target).not.toHaveBeenCalled();
  });
  it("wires both forms and mobile, native picker fallback, and server guard before storage", () => {
    const read = (p: string) => readFileSync(new URL("../../src/" + p, import.meta.url), "utf8");
    const ui = read("components/pos-preview/rw-product-popup.tsx");
    expect(ui).toContain("delegatedCatalogAccess&&!suphalakBranch002PhotoPicker");
    expect(ui).toContain("if(imageScopeBlocked||!file");
    expect(ui).toContain("if(image)await uploadImage(id,image)");
    const picker = read("components/pos-preview/suphalak-product-photo-picker.tsx");
    expect(picker).toContain("input.showPicker()");
    expect(picker).toContain("input.click()");
    expect(picker).toContain('capture="environment"');
    expect(picker).not.toContain("opacity-0");
    const page = read("app/preview/pos/stock/page.tsx");
    const table = read("components/pos-preview/stock-products-table.tsx");
    const phone = read("components/pos-preview/mobile-stock.tsx");
    expect(page).toContain("isSuphalakBranch002PhotoScope({tenantId:scope.session.tenant_id");
    expect(page.match(/suphalakBranch002PhotoPicker=\{suphalakBranch002PhotoPicker\}/g)).toHaveLength(3);
    expect(table).toContain("suphalakBranch002PhotoPicker={suphalakBranch002PhotoPicker}");
    expect(phone.match(/suphalakBranch002PhotoPicker=\{suphalakBranch002PhotoPicker\}/g)).toHaveLength(3);
    const route = read("app/api/pos/product-media/[productId]/route.ts");
    expect(route.indexOf("await assertSuphalakDelegatedPhotoUpload(scope, requestedBranchId, request)")).toBeLessThan(route.indexOf("await assertProductInMediaScope("));
    expect(route.indexOf("await assertProductInMediaScope(")).toBeLessThan(route.indexOf("await uploadObject(displayPath"));
  });
});
