import "server-only";

import { notFound, redirect } from "next/navigation";
import { PosSalesPageDenied } from "@/lib/pos-sales-page-denial";
import { FeatureGateError, requireTenantFeature } from "@/lib/feature-gate";
import { featureForPosPermission } from "@/lib/pos-feature-map";
import { PosGuardError, requirePermission, requirePosSession, type PosPermission, type PosSessionScope } from "@/lib/pos-session-guard";

// Resolve the page session before package-specific permission checks. A missing
// session must enter the same deliberate login recovery path, not a server error.
export async function requirePosPageSession(): Promise<PosSessionScope> {
  try {
    return await requirePosSession();
  } catch (error) {
    if (error instanceof PosGuardError && error.status === 401) {
      redirect("/login/store?from=pos-session");
    }
    // Keep permission, subscription and transient failures intact.
    throw error;
  }
}

export async function requirePosPagePermission(permission: PosPermission, fallbackPath = "/preview/pos", explainSalesDenial = false): Promise<PosSessionScope> {
  try {
    const scope = await requirePosSession();
    if (String(scope.session.role ?? "").trim().toLowerCase() === "kitchen") {
      redirect("/preview/pos/kitchen");
    }
    requirePermission(scope, permission);
    const feature = featureForPosPermission(permission);
    if (feature) {
      await requireTenantFeature(scope.session.tenant_id, feature, scope.session.branch_id);
    }
    return scope;
  } catch (error) {
    // Next.js redirects/notFound are control-flow exceptions; preserve them.
    if (error && typeof error === "object" && "digest" in error) throw error;

    // A genuinely expired/invalid POS session needs a deliberate login.
    // The recovery marker prevents login's auto-forward from creating a loop.
    if (error instanceof PosGuardError && error.status === 401) {
      const loginPath = fallbackPath.startsWith("/login/") ? fallbackPath : "/login/store";
      redirect(`${loginPath}${loginPath.includes("?") ? "&" : "?"}from=pos-session`);
    }

    // Unauthorized roles and disabled features must NOT be sent to a login
    // screen that immediately recognizes the same valid POS session again.
    if (error instanceof FeatureGateError && error.code === "feature_not_enabled") {
      if (explainSalesDenial) throw new PosSalesPageDenied("feature");
      notFound();
    }
    if (error instanceof PosGuardError && (error.status === 403 || error.status === 409)) {
      if (explainSalesDenial) throw new PosSalesPageDenied(
        error.code === "subscription_access_locked" ? "subscription" :
        error.code === "missing_active_shift" || error.code === "shift_not_open" ? "shift" : "permission"
      );
      notFound();
    }

    // Transient DB/feature lookups stay on a stable error boundary with a
    // manual retry; they are not evidence the customer's session expired.
    throw error;
  }
}
