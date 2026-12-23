import { cookies } from "next/headers";
import type { AuthContext } from "@/lib/auth-context";
import { getAuthContext } from "@/lib/auth-context";
import { PosGuardError, requireActiveShift, requirePermission, requirePosSession, type PosPermission, type PosSessionScope } from "@/lib/pos-session-guard";
import { resolveSessionCookieConfig } from "@/lib/server/pos-session";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";

type PosApiAuthInput = {
  requireBranchScope?: boolean;
  requiredPermission?: PosPermission;
  requiredPermissions?: PosPermission[];
};

type KitchenApiAuthInput = {
  requiredPermission?: PosPermission;
};

const posSessionScopeInFlight = new Map<string, Promise<PosSessionScope>>();

function normalizeBranchRole(role: string): AuthContext["branchRole"] {
  if (role === "owner" || role === "manager" || role === "staff" || role === "accountant") {
    return role;
  }
  return "staff";
}

function toAuthContext(scope: PosSessionScope): AuthContext {
  return {
    userId: scope.session.user_id,
    tenantId: scope.session.tenant_id,
    branchId: scope.session.branch_id,
    branchRole: normalizeBranchRole(scope.session.role),
    platformRole: "tenant_user"
  };
}

// Restore only the restaurant cashier's operational surface on the authenticated
// HUA branch 002 POS-118 terminal. Never promote the account or grant tables:manage.
function isHuaPos118TableCashier(scope: PosSessionScope): boolean {
  const session = scope.session;
  return session.role === "staff" && session.status === "active" &&
    Boolean(session.user_id) &&
    session.tenant_id === "81c69db0-930a-4312-9319-80fcf61b4449" &&
    session.branch_id === "98845064-c288-42ad-bf7c-80185e40c90b" &&
    session.device_id === "03af6b52-18e3-4a55-a480-8d10ba51d354" &&
    session.device_code === "POS-118" &&
    scope.permissions.includes("sales:enter");
}

// A retained staff session must not outlive a device disable/maintenance change.
// Read only the exact registered device, fail closed, and avoid the existing
// legacy runtime-policy fallback/cache for this newly scoped cashier exception.
async function requireHuaPos118ActiveDevice(scope: PosSessionScope): Promise<void> {
  const session = scope.session;
  const { data, error } = await getSupabaseServiceClient()
    .from("branch_devices")
    .select("id,device_code,status")
    .eq("tenant_id", session.tenant_id)
    .eq("branch_id", session.branch_id)
    .eq("id", session.device_id)
    .eq("device_code", session.device_code)
    .maybeSingle<{ id: string; device_code: string; status: string }>();
  if (error) {
    throw new PosGuardError("pos_device_policy_unavailable", "Cashier device policy is unavailable.", 503);
  }
  if (!data || data.id !== session.device_id || data.device_code !== session.device_code || data.status !== "active") {
    throw new PosGuardError("pos_device_unavailable", "Cashier device is not available.", 423);
  }
}

function hasImplicitPosApiPermission(scope: PosSessionScope, permission: PosPermission): boolean {
  const role = String(scope.session.role ?? "").trim().toLowerCase();
  return (permission === "monitor:view" && role === "manager") ||
    (permission === "tables:view" && isHuaPos118TableCashier(scope));
}

async function requirePosSessionSingleFlight(): Promise<PosSessionScope> {
  const config = resolveSessionCookieConfig();
  const cookieStore = await cookies();
  const sessionId = String(cookieStore.get(config.sessionIdName)?.value ?? "").trim();

  if (!sessionId) {
    return requirePosSession();
  }

  const existing = posSessionScopeInFlight.get(sessionId);
  if (existing) {
    return existing;
  }

  const pending = requirePosSession();
  posSessionScopeInFlight.set(sessionId, pending);
  try {
    return await pending;
  } finally {
    if (posSessionScopeInFlight.get(sessionId) === pending) {
      posSessionScopeInFlight.delete(sessionId);
    }
  }
}

export async function getPosApiAuthContext(input: PosApiAuthInput = {}): Promise<AuthContext> {
  const { requireBranchScope = true, requiredPermission, requiredPermissions } = input;
  const permissions = [...(requiredPermission ? [requiredPermission] : []), ...(requiredPermissions ?? [])];

  try {
    const scope = await requirePosSessionSingleFlight();
    if (String(scope.session.role ?? "").trim().toLowerCase() === "kitchen") {
      throw new PosGuardError("forbidden_kitchen_role", "Kitchen role cannot access this POS endpoint.", 403);
    }
    for (const permission of permissions) {
      if (hasImplicitPosApiPermission(scope, permission)) {
        if (permission === "tables:view") await requireHuaPos118ActiveDevice(scope);
        continue;
      }
      requirePermission(scope, permission);
    }
    return toAuthContext(scope);
  } catch (error) {
    if (error instanceof PosGuardError && error.code === "forbidden_kitchen_role") {
      throw error;
    }
    if (permissions.length > 0) {
      throw error;
    }
    return getAuthContext({ requireBranchScope });
  }
}

/**
 * Restricted cashier operation guard shared by open-bill and the QR-issue wrapper.
 * Empty cancellation, moving bills and QR-order review retain tables:manage.
 */
export async function getPosTableCashierOpenAuthContext(): Promise<{ auth: AuthContext; staffShiftId: string | null }> {
  const scope = await requirePosSessionSingleFlight();
  if (!isHuaPos118TableCashier(scope)) {
    if (scope.session.role === "kitchen") {
      throw new PosGuardError("forbidden_kitchen_role", "Kitchen role cannot access this POS endpoint.", 403);
    }
    requirePermission(scope, "tables:manage");
    return { auth: toAuthContext(scope), staffShiftId: null };
  }

  requirePermission(scope, "sale:create");
  await requireHuaPos118ActiveDevice(scope);
  // Do not let an authenticated cashier open bills against someone else's shift.
  if (!scope.session.shift_id) {
    throw new PosGuardError("missing_active_shift", "Open shift is required before sales access.", 409);
  }
  const { shift } = await requireActiveShift(scope);
  if (shift.id !== scope.session.shift_id || shift.tenant_id !== scope.session.tenant_id ||
      shift.branch_id !== scope.session.branch_id || shift.device_code !== scope.session.device_code ||
      shift.status !== "open") {
    throw new PosGuardError("shift_scope_mismatch", "Assigned shift is not open on this device.", 409);
  }
  return { auth: toAuthContext(scope), staffShiftId: shift.id };
}

/**
 * Only the table QR issuance POST opts into the existing POS-118 cashier guard.
 * The issuer independently requires an active table and open bill in the authenticated branch.
 * Never grant tables:manage or reuse this for QR-order review or other mutations.
 */
export async function getPosTableCashierQrIssueAuthContext(): Promise<AuthContext> {
  const { auth } = await getPosTableCashierOpenAuthContext();
  return auth;
}

export async function getKitchenApiAuthContext(input: KitchenApiAuthInput = {}): Promise<AuthContext> {
  const scope = await requirePosSessionSingleFlight();
  const role = String(scope.session.role ?? "").trim().toLowerCase();
  if (role !== "owner" && role !== "manager" && role !== "staff" && role !== "kitchen") {
    throw new PosGuardError("kitchen_access_forbidden", "This role cannot access Kitchen endpoints.", 403);
  }
  if (role !== "kitchen" && input.requiredPermission) {
    requirePermission(scope, input.requiredPermission);
  }
  return toAuthContext(scope);
}
