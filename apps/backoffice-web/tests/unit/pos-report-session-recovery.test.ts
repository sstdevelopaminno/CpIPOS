import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => { throw new Error("redirect:" + url); }),
  notFound: vi.fn()
}));
vi.mock("@/lib/pos-session-guard", () => ({
  PosGuardError: class PosGuardError extends Error {
    constructor(public code: string, message: string, public status: number) {
      super(message);
    }
  },
  requirePosSession: vi.fn(),
  requirePermission: vi.fn()
}));
vi.mock("@/lib/feature-gate", () => ({
  FeatureGateError: class FeatureGateError extends Error {},
  requireTenantFeature: vi.fn()
}));
vi.mock("@/lib/pos-feature-map", () => ({ featureForPosPermission: vi.fn() }));
vi.mock("@/lib/pos-sales-page-denial", () => ({ PosSalesPageDenied: class extends Error {} }));

import { redirect } from "next/navigation";
import { requirePosPageSession } from "@/lib/pos-page-guard";
import { PosGuardError, requirePosSession, type PosSessionScope } from "@/lib/pos-session-guard";

describe("POS report page session recovery", () => {
  beforeEach(() => vi.resetAllMocks());

  it("redirects a missing or expired POS session to deliberate login", async () => {
    vi.mocked(redirect).mockImplementation((url) => { throw new Error("redirect:" + url); });
    for (const code of ["missing_pos_session", "expired_pos_session"]) {
      vi.mocked(requirePosSession).mockRejectedValueOnce(new PosGuardError(code, code, 401));
      await expect(requirePosPageSession()).rejects.toThrow("redirect:/login/store?from=pos-session");
    }
    expect(redirect).toHaveBeenCalledTimes(2);
  });

  it("preserves a valid session and its original scope", async () => {
    const scope = { session: { tenant_id: "tenant", branch_id: "branch" } } as PosSessionScope;
    vi.mocked(requirePosSession).mockResolvedValueOnce(scope);
    expect(await requirePosPageSession()).toBe(scope);
    expect(redirect).not.toHaveBeenCalled();
  });

  it("does not redirect forbidden, subscription or transient failures", async () => {
    for (const error of [
      new PosGuardError("forbidden", "forbidden", 403),
      new PosGuardError("subscription_access_locked", "locked", 409),
      new Error("database unavailable")
    ]) {
      vi.mocked(requirePosSession).mockRejectedValueOnce(error);
      await expect(requirePosPageSession()).rejects.toBe(error);
    }
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each(["sales-summary", "sales-list"])("uses recovery before menu checks in %s", (page) => {
    const source = readFileSync(path.resolve(__dirname, "../../src/app/preview/pos", page, "page.tsx"), "utf8");
    expect(source).toContain("const posMenuScope = await requirePosPageSession();");
    expect(source).not.toMatch(/await requirePosSession\(/);
    expect(source.indexOf("await requirePosPageSession()")).toBeLessThan(source.indexOf("await assertPosMenuPageAllowed("));
    expect(source).toContain("requirePosPagePermission(");
  });
});
