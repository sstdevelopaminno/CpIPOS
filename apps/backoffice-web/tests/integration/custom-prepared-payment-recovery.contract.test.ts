import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(new URL("../../src/" + p, import.meta.url), "utf8");
const center = read("components/pos-preview/pos-subscription-center.tsx");
const api = read("app/api/pos/billing/requests/route.ts");
const dialog = read("components/pos-preview/package-lock-dialog.tsx");
const sidebar = read("components/pos-preview/pos-shell-sidebar.tsx");
const more = read("components/pos-preview/pos-more-workspace.tsx");
const settings = read("components/pos-preview/pos-settings-workspace.tsx");
const page = read("app/preview/pos/payments/package/page.tsx");
const featureSnapshot = read("app/api/pos/features/route.ts");

describe("CUSTOM payment recovery without granting sales", () => {
  it("links from package lock only for IT-enabled CUSTOM owner management", () => {
    expect(dialog).toContain('showPaymentRecovery = false');
    expect(dialog).toContain('/preview/pos/payments/package?mode=payment-notice');
    expect(sidebar).toContain('policyReady && isCustom && sessionRole === "owner" && menuPolicy["main.package_payment"] === true');
    expect(more).toContain('policyReady && isCustom && role === "owner" && menuPolicy["main.package_payment"] === true');
    expect(settings).toContain('policyReady && isCustom && canManage && menuVisible("main.package_payment")');
    expect(page).toContain('assertPosMenuPageAllowed(scope.session.tenant_id, "/preview/pos/payments/package")');
    expect(page).toContain('scope.session.role === "owner"');
    expect(featureSnapshot).toContain('if (contract.status === "trial") return false');
  });
  it("uses the canonical prepared amount and existing request ID", () => {
    expect(center).toContain('getPreparedCustomPaymentAmount(pending, billingDue, snapshot.contract.package_id)');
    expect(center).toContain('tab === "notice" && isCurrentCustomPreparedPayment ? preparedCustomPaymentAmount');
    expect(center).toContain('params.get("mode") === "payment-notice" && isOwner && !demo');
    expect(center).toContain('pendingCanAcceptPayment && pending');
    expect(center).toContain('? pending.id : crypto.randomUUID()');
    expect(api).toContain('scope.session.role !== "owner"');
    expect(api).toContain('existingById.tenant_id !== scope.session.tenant_id');
    expect(api).toContain('canonicalDue?.open_request_id === requestKey');
    expect(api).toContain('getPreparedCustomPaymentAmount(prepared, canonicalDue, snapshot.contract.package_id)');
    expect(api).toContain('custom_payment_amount_unverified');
  });
});
