import "server-only";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import type { Pos118CashierMethod } from "./table-qr-checkout-policy";
import { isPos118RestaurantBranch } from "./pos118-restaurant-presentation";

// This writes only presentation metadata, never payment records or order state.
// CAS fails closed on a concurrent lock/revision/close. All identifiers come
// from the authenticated payment-lock RPC, not a customer's QR request.
export async function publishPos118CheckoutMethod(args: {
  tenant_id: string; branch_id: string; tableId: string; orderId: string;
  sessionId: string; method: Pos118CashierMethod;
}) {
  if (!isPos118RestaurantBranch(args)) throw new Error("pos118_checkout_scope");
  const db = getSupabaseServiceClient();
  const [session, order] = await Promise.all([
    db.from("table_bill_sessions").select("metadata,updated_at,status,order_id,closed_at")
      .eq("tenant_id", args.tenant_id).eq("branch_id", args.branch_id).eq("table_id", args.tableId)
      .eq("id", args.sessionId).maybeSingle(),
    db.from("orders").select("id,updated_at,grand_total,paid_total,status")
      .eq("tenant_id", args.tenant_id).eq("branch_id", args.branch_id).eq("table_id", args.tableId)
      .eq("id", args.orderId).maybeSingle()
  ]);
  const metadata = session.data?.metadata as Record<string, unknown> | null;
  const lockRevision = metadata?.payment_lock_updated_at;
  if (session.error || order.error || !session.data || !order.data || session.data.closed_at ||
      session.data.status !== "pending_payment" || session.data.order_id !== args.orderId ||
      metadata?.payment_lock_status !== "pending_payment" || typeof lockRevision !== "string" ||
      !["draft","queued","preparing"].includes(order.data.status) || Number(order.data.paid_total) !== 0 ||
      !Number.isFinite(Number(order.data.grand_total)) || Number(order.data.grand_total) <= 0) throw new Error("pos118_checkout_changed");
  const marker = {
    order_id: args.orderId, order_revision: order.data.updated_at,
    lock_revision: lockRevision, total: Number(order.data.grand_total), method: args.method
  };
  const { data, error } = await db.from("table_bill_sessions")
    .update({ metadata: { ...metadata, pos118_qr_checkout: marker } })
    .eq("tenant_id", args.tenant_id).eq("branch_id", args.branch_id)
    .eq("table_id", args.tableId).eq("id", args.sessionId).eq("order_id", args.orderId)
    .eq("status", "pending_payment").is("closed_at", null)
    .eq("updated_at", session.data.updated_at).eq("metadata->>payment_lock_updated_at", lockRevision)
    .select("id").maybeSingle();
  if (error || !data) throw new Error("pos118_checkout_changed");
}
