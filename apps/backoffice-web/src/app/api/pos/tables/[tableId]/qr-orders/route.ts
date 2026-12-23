import { pos118LegacySalesFenceResponse } from "@/lib/pos118/legacy-sales-fence";
import { isRestaurantQrInternalReviewSource, resolveRestaurantQrKitchenFlags } from "@/lib/restaurant-qr-profile";
import { fail, ok } from "@/lib/http";
import { requirePosSession } from "@/lib/pos-session-guard";
import { getPosApiAuthContext } from "@/lib/pos-api-auth";
import { featureGateFail, requirePosApiFeature } from "@/lib/pos-api-feature-guard";
import { readThroughRuntimeCache } from "@/lib/route-runtime-cache";
import { loadTableQrAutomationPolicy } from "@/lib/services/table-qr-automation-policy-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { reviewPendingTableQrOrder } from "@/lib/table-qr-ordering";

type QrReviewOrderRow = {
  id: string;
  event_type: string | null;
  order_id: string | null;
  request_id: string | null;
  table_session_id: string | null;
  payload: Record<string, unknown> | null;
  review_status: string | null;
};

const ACTIVE_QR_REVIEW_TABLE_SESSION_STATUSES = new Set(["open", "ordering"]);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function isInternalKitchenConfirmRequest(requestId: string | null | undefined) {
  return String(requestId ?? "").includes(":kitchen-confirm:");
}

function isActionableRestaurantQrOrder(row: QrReviewOrderRow, activeTableSessionIds: Set<string>) {
  const payload = asRecord(row.payload);
  return row.event_type === "order"
    && row.review_status === "pending_pos_review"
    && row.order_id === null
    && !isRestaurantQrInternalReviewSource(payload.source)
    && !isInternalKitchenConfirmRequest(row.request_id)
    && Boolean(row.table_session_id && activeTableSessionIds.has(row.table_session_id));
}

async function filterActionableRestaurantQrOrders(args: {
  supabase: ReturnType<typeof getSupabaseServiceClient>;
  tenantId: string;
  branchId: string;
  rows: QrReviewOrderRow[];
}) {
  const tableSessionIds = Array.from(new Set(args.rows.map((row) => row.table_session_id).filter((id): id is string => Boolean(id))));
  if (tableSessionIds.length === 0) return [];
  const { data, error } = await args.supabase
    .from("table_bill_sessions")
    .select("id,status,closed_at")
    .eq("tenant_id", args.tenantId)
    .eq("branch_id", args.branchId)
    .in("id", tableSessionIds);
  if (error) throw new Error(`table_qr_orders_query_failed:${error.message}`);
  const activeTableSessionIds = new Set(
    ((data ?? []) as Array<{ id: string; status: string | null; closed_at: string | null }>)
      .filter((session) => !session.closed_at && ACTIVE_QR_REVIEW_TABLE_SESSION_STATUSES.has(String(session.status ?? "")))
      .map((session) => session.id)
  );
  return args.rows.filter((row) => isActionableRestaurantQrOrder(row, activeTableSessionIds)).slice(0, 1);
}
export async function GET(request: Request, context: { params: Promise<{ tableId: string }> }) {
  const startedAt = Date.now();
  const withTiming = (response: Response) => {
    response.headers.set("x-pos-table-qr-orders-ms", String(Date.now() - startedAt));
    return response;
  };
  try {
    const auth = await getPosApiAuthContext({ requireBranchScope: true, requiredPermission: "tables:view" });
    await requirePosApiFeature(auth, "qr_table_ordering");
    const flags = resolveRestaurantQrKitchenFlags({ tenantId: auth.tenantId, branchId: auth.branchId });
    const restaurantQrPendingOnly = flags.qr_pos_review_required;
    const { tableId } = await context.params;
    const searchParams = new URL(request.url).searchParams;
    const afterRaw = searchParams.get("after");
    const forceRefresh = searchParams.get("refresh") === "1";
    if (!tableId) return withTiming(fail("invalid_table_id", "tableId is required.", 422));

    const after = afterRaw && !Number.isNaN(new Date(afterRaw).getTime()) ? new Date(afterRaw).toISOString() : null;
    const cacheKey = `pos-table-qr-orders:${auth.tenantId}:${auth.branchId}:${tableId}:${restaurantQrPendingOnly ? "pending-fifo-v2" : "all"}:${after ?? "recent"}`;
    const { value: payload, source: cacheSource } = await readThroughRuntimeCache({
      key: cacheKey,
      ttlMs: restaurantQrPendingOnly ? 350 : 2500,
      staleIfErrorMs: 10000,
      forceRefresh,
      loader: async () => {
        const supabase = getSupabaseServiceClient();
        const cursorBoundary = new Date().toISOString();
        let query = supabase
          .from("table_qr_orders")
          .select("id,event_type,order_id,request_id,table_session_id,item_count,subtotal,payload,review_status,created_at")
          .eq("tenant_id", auth.tenantId!)
          .eq("branch_id", auth.branchId!)
          .eq("table_id", tableId)
          .eq("event_type", "order")
          .lte("created_at", cursorBoundary)
          .order("created_at", { ascending: true })
          .limit(restaurantQrPendingOnly ? 8 : 25);
        if (restaurantQrPendingOnly) {
          query = query.eq("review_status", "pending_pos_review");
        } else if (after) {
          query = query.gt("created_at", after);
        } else {
          query = query.gte("created_at", new Date(Date.now() - 5 * 60_000).toISOString());
        }

        const { data, error } = await query;
        if (error) throw new Error(`table_qr_orders_query_failed:${error.message}`);
        const rows = (data ?? []) as QrReviewOrderRow[];
        const items = restaurantQrPendingOnly
          ? await filterActionableRestaurantQrOrders({ supabase, tenantId: auth.tenantId!, branchId: auth.branchId!, rows })
          : rows;
        return { items, server_time: cursorBoundary };
      }
    });

    const response = ok(payload);
    response.headers.set("x-pos-table-qr-orders-cache", cacheSource);
    return withTiming(response);
  } catch (error) {
    const featureError = featureGateFail(error);
    if (featureError) return withTiming(featureError);
    const message = error instanceof Error ? error.message : "Authentication failed.";
    if (message.startsWith("table_qr_orders_query_failed:")) {
      return withTiming(fail("table_qr_orders_query_failed", message.slice("table_qr_orders_query_failed:".length), 500));
    }
    return withTiming(fail("table_qr_orders_failed", message, 401));
  }
}

export async function POST(request: Request, context: { params: Promise<{ tableId: string }> }) {
  const startedAt = Date.now();
  const withTiming = (response: Response) => {
    response.headers.set("x-pos-table-qr-review-ms", String(Date.now() - startedAt));
    return response;
  };
  try {
    const auth = await getPosApiAuthContext({ legacySalesWrite: true, requireBranchScope: true, requiredPermission: "tables:manage" });
    await requirePosApiFeature(auth, "qr_table_ordering");
    const { tableId } = await context.params;
    if (!tableId) return withTiming(fail("invalid_table_id", "tableId is required.", 422));
    const body = (await request.json().catch(() => null)) as {
      submission_id?: string;
      action?: "accept" | "reject";
      request_id?: string;
      accepted_item_indexes?: number[] | null;
    } | null;
    const submissionId = String(body?.submission_id ?? "").trim();
    const action = body?.action;
    const requestId = String(body?.request_id ?? request.headers.get("x-idempotency-key") ?? crypto.randomUUID()).trim();
    if (!submissionId) return withTiming(fail("missing_submission_id", "submission_id is required.", 422));
    if (action !== "accept" && action !== "reject") return withTiming(fail("invalid_review_action", "action must be accept or reject.", 422));

    const {session}=await requirePosSession();
    if(session.tenant_id!==auth.tenantId||session.branch_id!==auth.branchId)return withTiming(fail("pos_scope_mismatch","POS session scope mismatch",403));
    const policyTask=action === "accept" ? loadTableQrAutomationPolicy(auth, auth.branchId ?? undefined) : Promise.resolve(null);
    const [policy,result] = await Promise.all([policyTask,reviewPendingTableQrOrder({
      session,
      auth,
      tableId,
      submissionId,
      action,
      requestId,
      acceptedItemIndexes: Array.isArray(body?.accepted_item_indexes) ? body.accepted_item_indexes : null
    })]);
    return withTiming(ok({
      ...result,
      ...(policy ? {
        // An enabled policy does not prove successful dispatch.
        kitchen_sent: result.kitchen_sent,
        kitchen_auto_print_enabled: policy.effective.kitchen_auto_print_enabled
      } : {})
    }));
  } catch (error) {
    const pos118Fence = pos118LegacySalesFenceResponse(error);
    if (pos118Fence) return pos118Fence;
    const featureError = featureGateFail(error);
    if (featureError) return withTiming(featureError);
    const message = error instanceof Error ? error.message : "Unable to review QR order.";
    if (message === "QR_REVIEW_SUBMISSION_NOT_FOUND") return withTiming(fail("qr_review_submission_not_found", "QR submission was not found for this table.", 404));
    if (message === "QR_REVIEW_NOT_PENDING" || message === "QR_REVIEW_CONFIRM_IN_PROGRESS") return withTiming(fail("qr_review_not_pending", "QR submission is no longer pending review.", 409));
    return withTiming(fail("qr_review_failed", message, 400));
  }
}
