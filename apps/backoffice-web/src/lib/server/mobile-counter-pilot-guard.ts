import { requireMobileCounterEntitlement } from "@/lib/server/mobile-counter-entitlement";
import "server-only";
import { PosGuardError, requirePosSession, requirePermission } from "@/lib/pos-session-guard";
import { requireTenantFeature } from "@/lib/feature-gate";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { mobileCounterShiftOwned } from "@/lib/mobile-counter-shift-identity";
import { resolveSessionCookieConfig } from "@/lib/server/pos-session";

/** Trusted enrollment and fresh session check, independent of shift state. */
export async function requireMobileCounterSession() {
  const config = resolveSessionCookieConfig();
  if (process.env.MOBILE_COUNTER_ONLY_DEPLOYMENT !== "true" ||
      process.env.MOBILE_COUNTER_PILOT_ENABLED !== "true" ||
      process.env.MOBILE_COUNTER_LOGIN_ENABLED !== "true" ||
      process.env.MOBILE_COUNTER_SESSION_ENABLED !== "true" ||
      config.domain || !config.secure ||
      !config.name.startsWith("__Host-mobile-counter-") ||
      !config.sessionIdName.startsWith("__Host-mobile-counter-")) {
    throw new PosGuardError("mobile_counter_denied", "Mobile counter is not enabled.", 403);
  }
  const scope = await requirePosSession();
  requirePermission(scope, "sales:enter");
  const s = scope.session;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const key = [s.tenant_id, s.branch_id, s.device_id];
  if (s.role !== "staff" || !s.device_code ||
      !key.every(v => typeof v === "string" && uuid.test(v)) ||
      !(process.env.MOBILE_COUNTER_PILOT_SCOPES ?? "").split(",").map(v => v.trim()).includes(key.join(":")) ||
      process.env.MOBILE_COUNTER_LOGIN_SCOPE?.trim() !== key.join(":")) {
    throw new PosGuardError("mobile_counter_denied", "Mobile counter scope denied.", 403);
  }
  await requireMobileCounterEntitlement(s.tenant_id, s.branch_id);
  await requireTenantFeature(s.tenant_id, "core_pos_sales", s.branch_id);
  const db = getPrimarySupabaseServiceClient();
  const [device, session] = await Promise.all([
    db.from("branch_devices").select("id,device_code,status,is_active,is_locked,metadata")
      .eq("id", s.device_id!).eq("tenant_id", s.tenant_id).eq("branch_id", s.branch_id).maybeSingle(),
    db.from("pos_sessions").select("id,shift_id,role,metadata")
      .eq("id", s.id).eq("tenant_id", s.tenant_id).eq("branch_id", s.branch_id)
      .eq("device_id", s.device_id!).eq("device_code", s.device_code)
      .eq("user_id", s.user_id).eq("status","active").is("revoked_at",null).gt("expires_at", new Date().toISOString()).maybeSingle()
  ]);
  if (device.error || session.error) throw new PosGuardError("mobile_counter_unavailable","Cannot verify mobile counter.",503);
  if (!device.data || device.data.is_active !== true || device.data.status !== "active" || device.data.is_locked !== false ||
      device.data.device_code !== s.device_code || device.data.metadata?.mobile_counter !== true ||
      !session.data || session.data.role !== "staff" || session.data.metadata?.source !== "mobile_counter_pilot") {
    throw new PosGuardError("mobile_counter_denied", "Mobile counter enrollment or session denied.", 403);
  }
  return { scope, shiftId: session.data.shift_id as string | null };
}

/** Never use a legacy branch-only shift fallback on mobile. */
export async function requireMobileCounterPilot() {
  const { scope, shiftId } = await requireMobileCounterSession();
  const s = scope.session;
  if (!shiftId) throw new PosGuardError("missing_active_shift", "A dedicated active counter shift is required.", 409);
  const result = await getPrimarySupabaseServiceClient().from("shifts")
    .select("id,tenant_id,branch_id,status,opened_at,closed_at,opened_by,device_code,metadata")
    .eq("id",shiftId).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id)
    .eq("device_code",s.device_code!).eq("status","open").maybeSingle();
  if (result.error) throw new PosGuardError("mobile_counter_unavailable","Cannot verify shift.",503);
  if (!result.data || !mobileCounterShiftOwned(result.data,s)) throw new PosGuardError("mobile_counter_shift_mismatch","A dedicated active counter shift is required.",409);
  return { scope, shift: result.data };
}
