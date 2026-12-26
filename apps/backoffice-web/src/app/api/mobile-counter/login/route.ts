import { requireMobileCounterEntitlement } from "@/lib/server/mobile-counter-entitlement";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { readPreEntryFlowState } from "@/lib/server/pre-entry-state";
import { resolveSessionCookieConfig } from "@/lib/server/pos-session";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { POST as verifyStore } from "@/app/api/auth/store-code/verify/route";
import { POST as selectBranch } from "@/app/api/auth/branches/select/route";
import { POST as verifyEmployee } from "@/app/api/auth/employee/verify-code/route";
import { selectMobileCounterDevice } from "@/app/api/auth/devices/select/select-handler";

export const dynamic = "force-dynamic";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function reply(code: string, status: number) {
  return NextResponse.json({ error: { code } }, { status, headers: { "Cache-Control": "private, no-store" } });
}
function noStore(response: Response) {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
async function pilot(request: Request) {
  const origin = process.env.MOBILE_COUNTER_LOGIN_ORIGIN?.trim();
  const config = resolveSessionCookieConfig();
  const key = process.env.MOBILE_COUNTER_LOGIN_SCOPE?.trim() ?? "";
  const [tenant, branch, device, ...rest] = key.split(":");
  if (process.env.MOBILE_COUNTER_ONLY_DEPLOYMENT !== "true" ||
      process.env.MOBILE_COUNTER_LOGIN_ENABLED !== "true" ||
      process.env.MOBILE_COUNTER_PILOT_ENABLED !== "true" ||
      !origin || !origin.startsWith("https://") || new URL(request.url).origin !== origin ||
      config.domain || !config.secure ||
      !config.name.startsWith("__Host-mobile-counter-") ||
      !config.sessionIdName.startsWith("__Host-mobile-counter-") ||
      !(process.env.POS_PREENTRY_FLOW_COOKIE_NAME ?? "").startsWith("__Host-mobile-counter-") ||
      rest.length || ![tenant, branch, device].every(v => typeof v === "string" && uuid.test(v)) ||
      !(process.env.MOBILE_COUNTER_PILOT_SCOPES ?? "").split(",").map(s => s.trim()).includes(key)) return null;
  await requireMobileCounterEntitlement(tenant, branch);
  const result = await getPrimarySupabaseServiceClient().from("branch_devices")
    .select("id,device_code,status,is_active,metadata")
    .eq("tenant_id", tenant).eq("branch_id", branch).eq("id", device).maybeSingle();
  const row = result.data;
  if (result.error || !row || row.is_active !== true || row.status !== "active" ||
      !row.device_code || row.metadata?.mobile_counter !== true) return null;
  return { tenant, branch, device, deviceCode: String(row.device_code) };
}

export async function GET(request: Request) {
  try {
    if (!await pilot(request)) return reply("pilot_not_configured", 403);
    return noStore(NextResponse.json({ data: { login_preview: true, session_enabled: process.env.MOBILE_COUNTER_SESSION_ENABLED === "true", checkout_enabled: false } }));
  } catch { return reply("pilot_unavailable", 503); }
}

/** Device claim is independently disabled until deployment and enrollment review. */
export async function POST(request: Request) {
  try {
    const config = await pilot(request);
    if (!config || request.headers.get("origin") !== new URL(request.url).origin) return reply("pilot_denied", 403);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return reply("invalid_request", 400);
    function forward(payload: object) {
      return new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(payload) });
    }
    if (body.step === "store") {
      if (typeof body.code !== "string" || !body.code.trim() || body.code.length > 128) return reply("invalid_store", 422);
      const response = await verifyStore(forward({ store_code: body.code.trim() }));
      if (!response.ok) return noStore(response);
      const result = await response.clone().json();
      if (!Array.isArray(result.data?.branches) || !result.data.branches.some((b: {id?: string}) => b.id === config.branch)) return reply("pilot_scope_denied", 403);
      return noStore(response);
    }
    const flow = readPreEntryFlowState(await cookies());
    if (!flow || flow.tenantId !== config.tenant) return reply("pilot_scope_denied", 403);
    if (body.step === "branch") return noStore(await selectBranch(forward({ branch_id: config.branch })));
    if (flow.branchId !== config.branch) return reply("pilot_scope_denied", 403);
    if (body.step === "employee") {
      if (typeof body.code !== "string" || !/^\d{1,32}$/.test(body.code)) return reply("invalid_employee", 422);
      const response = await verifyEmployee(forward({ employee_code: body.code }));
      if (!response.ok) return noStore(response);
      const result = await response.clone().json();
      if (result.data?.next_step !== "devices" && result.data?.next_step !== "remembered_device") return reply("cashier_permission_required", 403);
      return noStore(response);
    }
    if (body.step === "device") {
      if (process.env.MOBILE_COUNTER_SESSION_ENABLED !== "true") return reply("device_claim_not_released", 409);
      if (flow.stage !== "employee_verified") return reply("cashier_permission_required", 403);
      return noStore(await selectMobileCounterDevice(forward({ device_code: config.deviceCode, force_override: false }), {
        tenantId: config.tenant, branchId: config.branch, deviceId: config.device
      }));
    }
    return reply("invalid_request", 422);
  } catch { return reply("pilot_unavailable", 503); }
}
