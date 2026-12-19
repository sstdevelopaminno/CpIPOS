import { createHash } from "node:crypto";
import { loadPosRuntimeDevicePolicyForSession } from "@/lib/pos-device-status";
import { hasBranchFeature } from "@/lib/feature-gate";
import { fail, ok } from "@/lib/http";
import { requireActiveShift, requirePermission, requirePosSession, PosGuardError } from "@/lib/pos-session-guard";
import { resolvePrinterRoutes } from "@/lib/printing/printer-routing-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { restaurantCheckoutReady } from "@/lib/server/custom-restaurant-release";
import { validRestaurantId } from "@/lib/custom-restaurant/sale-choice";
import { prepareFoodTicketDocument } from "@/lib/custom-restaurant/food-ticket-document";
import type { AuthContext } from "@/lib/auth-context";

type State = { orderNo: string; orderType: "dine_in" | "takeaway"; tableName: string | null;
  items: unknown; previousItems: unknown; revision: number; jobId: string | null; jobStatus: string | null; canInspect?: boolean; paperVerified?: boolean };
class TicketError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}
async function scopeForTicket() {
  // Release fence: remove only in the reviewed end-to-end writer/UI release.
  if (process.env.CUSTOM_RESTAURANT_FOOD_TICKETS_RELEASED !== "true") throw new TicketError("restaurant_food_ticket_not_released", 503);
  const scope = await requirePosSession();
  if (!["owner", "manager", "staff"].includes(scope.session.role)) throw new TicketError("restaurant_food_ticket_denied", 403);
  requirePermission(scope, "sales:enter");
  requirePermission(scope, "sale:create");
  const { tenant_id: tenantId, branch_id: branchId, user_id: userId, device_code: deviceCode } = scope.session;
  if (!tenantId || !branchId || !deviceCode || !await restaurantCheckoutReady(tenantId, branchId))
    throw new TicketError("restaurant_food_ticket_denied", 403);
  if (!await hasBranchFeature(tenantId, branchId, "core_pos_sales")) throw new TicketError("restaurant_food_ticket_denied", 403);
  const policy = await loadPosRuntimeDevicePolicyForSession(scope.session);
  if (policy.block_sales) throw new TicketError("restaurant_food_ticket_device_blocked", 423);
  const { shift } = await requireActiveShift(scope);
  const canInspect = scope.session.role === "owner" || scope.session.role === "manager";
  const auth: AuthContext = { tenantId, branchId, userId, branchRole: scope.session.role === "owner" ? "owner" :
    scope.session.role === "manager" ? "manager" : "staff", platformRole: "tenant_user" };
  return { tenantId, branchId, userId, deviceCode, shiftId: shift.id, auth, canInspect };
}
function token(state: State) {
  // Token is a stale-preview guard, not authorization or a client-authored order.
  return createHash("sha256").update(JSON.stringify([state.orderNo, state.orderType, state.tableName, state.items, state.revision])).digest("hex");
}
function mapDbError(message: string): never {
  if (message.includes("RESTAURANT_FOOD_ORDER_OUT_OF_SCOPE")) throw new TicketError("restaurant_food_order_not_found", 404);
  if (message.includes("RESTAURANT_FOOD_")) throw new TicketError("restaurant_food_ticket_refresh_required", 409);
  throw new TicketError("restaurant_food_ticket_unavailable", 503);
}
async function loadState(scope: Awaited<ReturnType<typeof scopeForTicket>>, orderId: string) {
  const db = getSupabaseServiceClient();
  const args = { p_tenant_id: scope.tenantId, p_branch_id: scope.branchId, p_shift_id: scope.shiftId, p_order_id: orderId };
  const result = await db.rpc("custom_restaurant_food_ticket_state", args);
  if (result.error) mapDbError(result.error.message);
  const state = result.data as State | null;
  if (!state || !["dine_in", "takeaway"].includes(state.orderType) || !Number.isSafeInteger(state.revision) ||
    !Array.isArray(state.items) || !Array.isArray(state.previousItems)) throw new TicketError("restaurant_food_ticket_unavailable", 503);
  return { db, args, state };
}
function reply(value: unknown) {
  const response = ok(value);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
function errorResponse(error: unknown) {
  if (error instanceof PosGuardError || error instanceof TicketError) return fail(error.code, error.message, error.status);
  return fail("restaurant_food_ticket_snapshot_unavailable", "Refresh persisted food order before confirmation.", 409);
}
/** Preview only. Uses persisted items, so an unsaved cart is never sent. */
export async function GET(request: Request) {
  try {
    const scope = await scopeForTicket();
    const orderId = new URL(request.url).searchParams.get("order_id");
    if (!validRestaurantId(orderId)) return fail("invalid_food_order_id", "Invalid order.", 422);
    const { state } = await loadState(scope, orderId);
    const document = prepareFoodTicketDocument({ current: state.items, previous: state.previousItems,
      orderNo: state.orderNo, orderType: state.orderType, tableName: state.tableName,
      revision: state.revision + 1, paperWidthMm: 80 });
    return reply({ order_id: orderId, preview_token: token(state), revision: state.revision,
      job_id: state.jobId, job_status: state.jobStatus, delta: document?.delta ?? { additions: [], cancellations: [] },
      can_inspect: scope.canInspect && state.canInspect === true, paper_verified: state.paperVerified === true,
      can_confirm: Boolean(document) && (state.revision === 0 || state.jobStatus === "printed") });
  } catch (error) { return errorResponse(error); }
}
/** Explicit confirmation only, no kitchen dispatch, no drawer, no synchronous spool.
 * The candidate SQL must be separately approved and applied before enabling UI. */
export async function POST(request: Request) {
  try {
    const scope = await scopeForTicket();
    const body = await request.json().catch(() => null);
    if (!body || !validRestaurantId(body.order_id) || typeof body.preview_token !== "string" ||
      !/^[a-f0-9]{64}$/.test(body.preview_token)) return fail("invalid_food_ticket_confirmation", "Confirm a current preview.", 422);
    const { db, args, state } = await loadState(scope, body.order_id);
    if (token(state) !== body.preview_token) throw new TicketError("restaurant_food_ticket_refresh_required", 409);
    if (body.action !== undefined && body.action !== "paper_verified" && body.action !== "reprint")
      return fail("invalid_food_ticket_inspection", "Invalid inspection action.", 422);
    if (body.action !== undefined) {
      if (!scope.canInspect) throw new TicketError("restaurant_food_inspection_denied", 403);
      if (!state.canInspect || state.jobId !== body.expected_job_id || !validRestaurantId(body.expected_job_id))
        throw new TicketError("restaurant_food_ticket_refresh_required", 409);
      let printerId: string | null = null;
      if (body.action === "reprint") {
        const routes = await resolvePrinterRoutes({ auth: scope.auth, purpose: "receipt", legacyRole: "receipt", runtimeDeviceCode: scope.deviceCode });
        if (routes.length !== 1 || routes[0].copies !== 1 || routes[0].printer.printer_role !== "receipt" ||
          (routes[0].runtimeDeviceCode && routes[0].runtimeDeviceCode !== scope.deviceCode))
          throw new TicketError("restaurant_food_ticket_printer_not_configured", 409);
        printerId = routes[0].printer.id;
      }
      const result = await db.rpc("custom_restaurant_resolve_food_job", {
        ...args, p_actor_id: scope.userId, p_expected_job_id: body.expected_job_id, p_action: body.action, p_printer_id: printerId
      });
      if (result.error) mapDbError(result.error.message);
      return reply({ result: "inspected", ...(result.data as { revision: number; jobId: string; jobStatus: string }) });
    }
    if (state.revision > 0 && state.jobStatus !== "printed") {
      if (state.jobStatus === "pending" || state.jobStatus === "printing" || state.jobStatus === "retrying")
        return reply({ result: "waiting", job_id: state.jobId, job_status: state.jobStatus, revision: state.revision });
      throw new TicketError("restaurant_food_ticket_operator_review_required", 409);
    }
    const routes = await resolvePrinterRoutes({ auth: scope.auth, purpose: "receipt", legacyRole: "receipt", runtimeDeviceCode: scope.deviceCode });
    if (routes.length !== 1 || routes[0].copies !== 1 || routes[0].printer.printer_role !== "receipt" ||
      (routes[0].runtimeDeviceCode && routes[0].runtimeDeviceCode !== scope.deviceCode))
      throw new TicketError("restaurant_food_ticket_printer_not_configured", 409);
    const printer = routes[0].printer;
    if (printer.paper_width_mm !== 58 && printer.paper_width_mm !== 80) throw new TicketError("restaurant_food_ticket_printer_not_configured", 409);
    const document = prepareFoodTicketDocument({ current: state.items, previous: state.previousItems,
      orderNo: state.orderNo, orderType: state.orderType, tableName: state.tableName,
      revision: state.revision + 1, paperWidthMm: printer.paper_width_mm });
    if (!document) return reply({ result: "no_change", job_id: state.jobId, revision: state.revision });
    const result = await db.rpc("custom_restaurant_confirm_food_ticket", {
      ...args, p_actor_id: scope.userId, p_expected_revision: state.revision, p_expected_items: state.items,
      p_expected_context: { orderNo: state.orderNo, orderType: state.orderType, tableName: state.tableName },
      p_printer_id: printer.id, p_paper_width_mm: printer.paper_width_mm, p_payload_text: document.payloadText, p_payload_html: document.payloadHtml
    });
    if (result.error) mapDbError(result.error.message);
    return reply({ result: "queued", ...(result.data as { revision: number; jobId: string; jobStatus: string }) });
  } catch (error) { return errorResponse(error); }
}
