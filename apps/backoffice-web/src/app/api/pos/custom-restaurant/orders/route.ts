import { hasBranchFeature } from "@/lib/feature-gate";
import { invalidatePosScopeRuntimeCaches } from "@/lib/pos-cache-invalidation";
import { invalidatePosSalesListCacheForScope } from "@/lib/services/pos-sales-list-service";
import { fail, ok } from "@/lib/http";
import { loadPosRuntimeDevicePolicyForSession } from "@/lib/pos-device-status";
import { requireActiveShift, requirePermission, requirePosSession, PosGuardError } from "@/lib/pos-session-guard";
import { calculateTaxBreakdown, loadTaxSettings } from "@/lib/services/pos-settings-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { restaurantCheckoutReady } from "@/lib/server/custom-restaurant-release";
import { validRestaurantId } from "@/lib/custom-restaurant/sale-choice";
import type { AuthContext } from "@/lib/auth-context";

class WriterError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}
const invalid = () => new WriterError("invalid_restaurant_order", 422);
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
async function scopeForWrite() {
  // Not enabled by this candidate. Depends on independent SQL review, public
  // release approval, cashier save/payment integration and physical UAT.
  if (process.env.CUSTOM_RESTAURANT_ORDER_WRITER_RELEASED !== "true")
    throw new WriterError("restaurant_writer_not_released", 503);
  const scope = await requirePosSession();
  if (!["owner", "manager", "staff"].includes(scope.session.role)) throw new WriterError("restaurant_writer_denied", 403);
  requirePermission(scope, "sales:enter");
  requirePermission(scope, "sale:create");
  const { tenant_id: tenantId, branch_id: branchId, user_id: userId, device_code: deviceCode } = scope.session;
  if (!tenantId || !branchId || !deviceCode || !await restaurantCheckoutReady(tenantId, branchId) ||
      !await hasBranchFeature(tenantId, branchId, "core_pos_sales")) throw new WriterError("restaurant_writer_denied", 403);
  const policy = await loadPosRuntimeDevicePolicyForSession(scope.session);
  if (policy.block_sales) throw new WriterError("restaurant_writer_device_blocked", 423);
  const { shift } = await requireActiveShift(scope);
  const auth: AuthContext = { tenantId, branchId, userId, branchRole: scope.session.role === "owner" ? "owner" :
    scope.session.role === "manager" ? "manager" : "staff", platformRole: "tenant_user" };
  return { tenantId, branchId, userId, shiftId: shift.id, auth };
}
async function parseOrder(request: Request) {
  const raw = await request.text();
  if (raw.length > 250000) throw new WriterError("restaurant_order_too_large", 413);
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw invalid(); }
  const row = object(value);
  const { orderId, tableId, orderType, expectedRevision, requestId } = row;
  if ((orderId !== null && !validRestaurantId(orderId)) ||
      (orderType !== "dine_in" && orderType !== "takeaway") ||
      (orderType === "dine_in" ? !validRestaurantId(tableId) : tableId !== null) ||
      !integer(expectedRevision, 0, 2147483646) ||
      (orderId === null && expectedRevision !== 0) ||
      typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(requestId) ||
      !Array.isArray(row.items) || row.items.length > 100 || (orderId === null && row.items.length === 0)) throw invalid();
  const discountAmount = row.discountAmount ?? 0;
  if (typeof discountAmount !== "number" || !Number.isFinite(discountAmount) || discountAmount < 0 ||
      Math.abs(discountAmount * 100 - Math.round(discountAmount * 100)) > 0.000001) throw invalid();
  const memberId = row.memberId ?? null;
  if (memberId !== null && !validRestaurantId(memberId)) throw invalid();
  let subtotalSatang = 0;
  const ids = new Set<string>();
  const items = row.items.map((value: unknown) => {
    const item = object(value);
    const { cartLineId, productId, quantity, note } = item;
    if (!validRestaurantId(cartLineId) || !validRestaurantId(productId) ||
        ids.has(cartLineId.toLowerCase()) || !integer(quantity, 1, 999) ||
        typeof note !== "string" || note.length > 500) throw invalid();
    ids.add(cartLineId.toLowerCase());
    const selection = object(item.selection);
    if ((selection.priceKind !== "normal" && selection.priceKind !== "special") ||
        (selection.includedIngredientId !== null && !validRestaurantId(selection.includedIngredientId)) ||
        !Array.isArray(selection.extraPortions) || selection.extraPortions.length > 10) throw invalid();
    const extraIds = new Set<string>();
    let count = 0;
    const extraPortions = selection.extraPortions.map((value: unknown) => {
      const extra = object(value);
      if (!validRestaurantId(extra.ingredientId) || extraIds.has(extra.ingredientId.toLowerCase()) ||
          !integer(extra.quantity, 1, 10)) throw invalid();
      extraIds.add(extra.ingredientId.toLowerCase());
      count += extra.quantity;
      return { ingredientId: extra.ingredientId, quantity: extra.quantity };
    }).sort((a, b) => a.ingredientId.localeCompare(b.ingredientId));
    if (count > 10 || (count > 0 && selection.includedIngredientId === null)) throw invalid();
    const quote = object(item.expectedQuote);
    if (!integer(quote.basePriceSatang, 0, 9999999999) || !integer(quote.extraPriceSatang, 0, 9999999999) ||
        !integer(quote.unitPriceSatang, 0, 9999999999) ||
        quote.unitPriceSatang !== quote.basePriceSatang + quote.extraPriceSatang ||
        quote.priceKind !== selection.priceKind || quote.includedIngredientId !== selection.includedIngredientId ||
        !Array.isArray(quote.portions) || quote.portions.length > 11) throw invalid();
    // These values are only a stale-preview comparison. The RPC computes
    // prices and recipe from locked rows and rejects ANY mismatch atomically.
    subtotalSatang += quote.unitPriceSatang * quantity;
    if (!Number.isSafeInteger(subtotalSatang) || subtotalSatang > 9999999999) throw invalid();
    return { cartLineId, productId, quantity, note,
      selection: { priceKind: selection.priceKind, includedIngredientId: selection.includedIngredientId, extraPortions },
      expectedQuote: { basePriceSatang: quote.basePriceSatang, extraPriceSatang: quote.extraPriceSatang,
        unitPriceSatang: quote.unitPriceSatang, priceKind: quote.priceKind,
        includedIngredientId: quote.includedIngredientId, portions: quote.portions } };
  });
  if (Math.round(discountAmount * 100) > subtotalSatang) throw invalid();
  return { orderId, tableId, orderType, expectedRevision, requestId, items, subtotal: subtotalSatang / 100,
    discountAmount, memberId };
}
function mapDatabaseError(message: string): never {
  if (/RESTAURANT_(WRITER_NOT_RELEASED|WRITER_NOT_AUTHORIZED)/.test(message))
    throw new WriterError("restaurant_writer_unavailable", 503);
  if (/RESTAURANT_(ORDER_OUT_OF_SCOPE|PRODUCT_NOT_FOUND)/.test(message))
    throw new WriterError("restaurant_order_not_found", 404);
  if (/RESTAURANT_INSUFFICIENT_STOCK/.test(message))
    throw new WriterError("restaurant_insufficient_stock", 409);
  if (/RESTAURANT_/.test(message)) throw new WriterError("restaurant_refresh_required", 409);
  throw new WriterError("restaurant_writer_unavailable", 503);
}
/** Candidate explicit save only. No KDS, payment, drawer or print dispatch. */
export async function POST(request: Request) {
  try {
    const scope = await scopeForWrite();
    const db = getSupabaseServiceClient();
    // Resolve an uncertain request under the same DB lock as the writer. An
    // absent request is durably abandoned, not merely inferred from a 404.
    const abandonRequestId = new URL(request.url).searchParams.get("abandon_request_id");
    if (abandonRequestId !== null) {
      if (!/^[a-zA-Z0-9_-]{8,128}$/.test(abandonRequestId)) throw invalid();
      const result = await db.rpc("custom_restaurant_abandon_request_v1", {
        p_tenant: scope.tenantId, p_branch: scope.branchId, p_shift: scope.shiftId,
        p_actor: scope.userId, p_request_id: abandonRequestId
      });
      if (result.error) mapDatabaseError(result.error.message);
      if (result.data !== "committed" && result.data !== "abandoned")
        throw new WriterError("restaurant_writer_unavailable", 503);
      const response = ok({ outcome: result.data });
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    const body = await parseOrder(request);
    const tax = calculateTaxBreakdown(body.subtotal - body.discountAmount, await loadTaxSettings(scope.auth));
    let member = null;
    if (body.memberId) {
      const record = await db.from("mobile_members").select("id,name,phone,member_token,points_balance,stamp_balance")
        .eq("tenant_id", scope.tenantId).eq("branch_id", scope.branchId).eq("id", body.memberId)
        .is("deleted_at", null).eq("status", "active").maybeSingle();
      if (record.error || !record.data) throw new WriterError("restaurant_member_not_available", 409);
      member = { id: record.data.id, name: record.data.name, phone: record.data.phone,
        code: record.data.member_token ?? record.data.id, points: record.data.points_balance, stamps: record.data.stamp_balance };
    }
    const result = await db.rpc("custom_restaurant_write_order_v1", {
      p_tenant: scope.tenantId, p_branch: scope.branchId, p_shift: scope.shiftId, p_actor: scope.userId,
      p_order_id: body.orderId, p_table: body.tableId, p_order_type: body.orderType,
      p_request_id: body.requestId, p_expected_revision: body.expectedRevision, p_order_no: null,
      p_items: body.items, p_financial: { subtotal: body.subtotal, discountAmount: body.discountAmount, member,
        taxTotal: tax.tax_total, grandTotal: tax.grand_total, taxLines: tax.lines }
    });
    if (result.error) mapDatabaseError(result.error.message);
    invalidatePosScopeRuntimeCaches({ tenantId: scope.tenantId, branchId: scope.branchId });
    invalidatePosSalesListCacheForScope({ tenantId: scope.tenantId, branchId: scope.branchId });
    const response = ok(result.data);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    if (error instanceof PosGuardError || error instanceof WriterError) return fail(error.code, error.message, error.status);
    return fail("restaurant_writer_unavailable", "Refresh the order before retrying.", 503);
  }
}

/** Recovery is read-only: do not automatically repeat an uncertain save. */
export async function GET(request: Request) {
  try {
    const scope = await scopeForWrite();
    const search = new URL(request.url).searchParams;
    const orderId = search.get("order_id"), requestId = search.get("request_id");
    if ((orderId === null) === (requestId === null) ||
        (orderId !== null && !validRestaurantId(orderId)) ||
        (requestId !== null && !/^[a-zA-Z0-9_-]{8,128}$/.test(requestId))) throw invalid();
    const result = await getSupabaseServiceClient().rpc("custom_restaurant_read_order_v1", {
      p_tenant: scope.tenantId, p_branch: scope.branchId, p_shift: scope.shiftId, p_actor: scope.userId,
      p_order_id: orderId, p_request_id: requestId
    });
    if (result.error) mapDatabaseError(result.error.message);
    if (!result.data) throw new WriterError("restaurant_order_not_found", 404);
    const response = ok(result.data);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    if (error instanceof PosGuardError || error instanceof WriterError) return fail(error.code, error.message, error.status);
    return fail("restaurant_writer_unavailable", "Refresh the order before retrying.", 503);
  }
}
