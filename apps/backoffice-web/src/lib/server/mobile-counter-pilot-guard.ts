import "server-only";
import { PosGuardError, requirePosSession, requirePermission, requireActiveShift } from "@/lib/pos-session-guard";
import { requireTenantFeature } from "@/lib/feature-gate";

/** Pilot only. Exact tenant/branch/device IDs supplied by trusted server config.
 * Missing or malformed config denies access. Never trust a client scope.
 */
export async function requireMobileCounterPilot() {
  const scope = await requirePosSession();
  requirePermission(scope, "sales:enter");
  const { session } = scope;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const key = [session.tenant_id, session.branch_id, session.device_id];
  const allowed = (process.env.MOBILE_COUNTER_PILOT_SCOPES ?? "").split(",").map(s => s.trim());
  if (process.env.MOBILE_COUNTER_PILOT_ENABLED !== "true" ||
      !key.every(v => typeof v === "string" && uuid.test(v)) ||
      !allowed.includes(key.join(":"))) {
    throw new PosGuardError("mobile_counter_denied", "Mobile counter is not enabled for this device.", 403);
  }
  await requireTenantFeature(session.tenant_id, "core_pos_sales", session.branch_id);
  const { shift } = await requireActiveShift(scope);
  if (!session.shift_id || shift.id !== session.shift_id ||
      shift.tenant_id !== session.tenant_id || shift.branch_id !== session.branch_id ||
      !session.device_code || shift.device_code !== session.device_code ||
      shift.status !== "open") {
    throw new PosGuardError("mobile_counter_shift_mismatch", "A dedicated active counter shift is required.", 403);
  }
  return { scope, shift };
}
