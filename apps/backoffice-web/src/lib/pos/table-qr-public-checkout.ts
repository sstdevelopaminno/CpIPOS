import "server-only";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { generateBillingPromptPayQr } from "@/lib/payments/promptpay-billing-qr";
import { canDisplayTableTransfer, publicTableImageUrl, readPos118CashierMethod, type Pos118CashierMethod } from "./table-qr-checkout-policy";
import type { resolveTableQrContext } from "@/lib/table-qr-ordering";

type Context = Awaited<ReturnType<typeof resolveTableQrContext>>;
type Bill = { subtotal: number; discount_amount: number; tax_total: number; grand_total: number; paid_total: number; status: string; updated_at: string };
type Account = { branch_id: string | null; applies_to_all_branches: boolean; qr_mode: string | null; promptpay_phone: string | null; qr_image_url: string | null };

export async function loadTableQrPublicCheckout(context: Context, transfer: boolean) {
  const db = getSupabaseServiceClient();
  const orderId = context.table_session_order_id;
  const empty = { subtotal: 0, discount: 0, tax: 0, total: 0, qr_url: null as string | null, qr_static: false, transfer_state: "waiting" as "waiting" | "unavailable" | "ready", cashier_method: null as Pos118CashierMethod | null, bill_revision: context.table_session_updated_at };
  if (!orderId) return empty;
  const orderQuery = () => db.from("orders").select("subtotal,discount_amount,tax_total,grand_total,paid_total,status,updated_at")
    .eq("tenant_id", context.tenant_id).eq("branch_id", context.branch_id).eq("table_id", context.table_id).eq("id", orderId).maybeSingle<Bill>();
  const { data: order, error } = await orderQuery();
  if (error) throw new Error("table_checkout_read_failed");
  if (!order) return empty;
  const bill = { ...empty, subtotal: Number(order.subtotal), discount: Number(order.discount_amount), tax: Number(order.tax_total), total: Number(order.grand_total) };
  if (context.table_session_status !== "pending_payment" || context.table_status !== "pending_payment" || Number(order.paid_total) !== 0) return bill;
  const sessionQuery = () => db.from("table_bill_sessions")
    .select("status,order_id,updated_at,closed_at,metadata").eq("tenant_id", context.tenant_id).eq("branch_id", context.branch_id)
    .eq("id", context.table_session_id).eq("table_id", context.table_id).maybeSingle();
  const { data: initialSession, error: sessionError } = await sessionQuery();
  if (sessionError || !initialSession || initialSession.closed_at || initialSession.status !== "pending_payment" ||
    initialSession.order_id !== orderId || initialSession.updated_at !== context.table_session_updated_at) return bill;
  const method = readPos118CashierMethod(initialSession.metadata, { id: orderId, updated_at: order.updated_at, total: bill.total });
  bill.cashier_method = method;
  if (!transfer || method !== "bank_transfer") return bill;
  const [payments, reviews, accounts] = await Promise.all([
    db.from("payments").select("id").eq("tenant_id", context.tenant_id).eq("branch_id", context.branch_id).eq("order_id", orderId).limit(1),
    db.from("table_qr_orders").select("id").eq("tenant_id", context.tenant_id).eq("branch_id", context.branch_id)
      .eq("table_session_id", context.table_session_id).eq("event_type", "order").or("review_status.in.(pending_pos_review,kitchen_confirming),and(review_status.is.null,order_id.is.null)").limit(1),
    db.from("tenant_payment_accounts").select("branch_id,applies_to_all_branches,qr_mode,promptpay_phone,qr_image_url")
      .eq("tenant_id", context.tenant_id).eq("is_active", true)
      .or(`branch_id.eq.${context.branch_id},applies_to_all_branches.eq.true`)
      .order("applies_to_all_branches", { ascending: true }).order("updated_at", { ascending: false })
  ]);
  if (payments.error || reviews.error || accounts.error) return { ...bill, transfer_state: "unavailable" as const };
  if (!canDisplayTableTransfer({ tableStatus: context.table_status, sessionStatus: context.table_session_status,
    orderStatus: order.status, total: bill.total, paid: Number(order.paid_total),
    hasPayment: Boolean(payments.data?.length), hasPendingReview: Boolean(reviews.data?.length) })) return bill;
  // Identical priority to the authenticated cashier sales catalog.
  const available = (accounts.data ?? []) as Account[];
  const account = available.find(a => a.branch_id === context.branch_id && a.applies_to_all_branches !== true)
    ?? available.find(a => a.applies_to_all_branches === true);
  if (!account) return { ...bill, transfer_state: "unavailable" as const };
  const staticQr = account.qr_mode === "qr_image";
  const qrUrl = staticQr ? publicTableImageUrl(account.qr_image_url)
    : (account.qr_mode === "promptpay_link" || account.qr_mode == null) && account.promptpay_phone
      ? await generateBillingPromptPayQr(account.promptpay_phone, bill.total) : null;
  if (!qrUrl) return { ...bill, transfer_state: "unavailable" as const };
  // Re-read the session and order to avoid displaying a changed/closed bill.
  const [latest, session] = await Promise.all([orderQuery(), sessionQuery()]);
  if (latest.error || session.error || !latest.data || !session.data || session.data.closed_at ||
    session.data.status !== "pending_payment" || session.data.order_id !== orderId ||
    session.data.updated_at !== context.table_session_updated_at || latest.data.updated_at !== order.updated_at ||
    Number(latest.data.grand_total) !== bill.total || Number(latest.data.paid_total) !== 0 || latest.data.status !== order.status ||
    readPos118CashierMethod(session.data.metadata, { id: orderId, updated_at: latest.data.updated_at, total: bill.total }) !== "bank_transfer") return { ...bill, cashier_method: null };
  return { ...bill, qr_url: qrUrl, qr_static: staticQr, transfer_state: "ready" as const };
}
