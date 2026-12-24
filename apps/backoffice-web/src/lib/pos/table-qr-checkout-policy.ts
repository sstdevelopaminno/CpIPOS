// A public table link is not a payment authorization. Only show a payment
// instruction for a cashier-locked, fully reviewed, unpaid order.
export function canDisplayTableTransfer(input: {
  tableStatus: string; sessionStatus: string; orderStatus: string;
  total: number; paid: number; hasPayment: boolean; hasPendingReview: boolean;
}) {
  return input.tableStatus === "pending_payment" && input.sessionStatus === "pending_payment"
    && ["draft", "queued", "preparing"].includes(input.orderStatus)
    && Number.isFinite(input.total) && input.total > 0
    && input.paid === 0 && !input.hasPayment && !input.hasPendingReview;
}

export function publicTableImageUrl(value: string | null | undefined) {
  const url = value?.trim() ?? "";
  if (/^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(url)) return url;
  if (/^\/(?!\/)[a-z0-9/_\-.]+$/i.test(url)) return url;
  try { const parsed = new URL(url); return parsed.protocol === "https:" && !parsed.username && !parsed.password ? url : null; }
  catch { return null; }
}

// Presentation only: bind a staff-selected method to the exact cash-desk lock
// and authoritative order revision. A generic review/payment lock is NOT proof
// that the cashier has selected transfer.
export type Pos118CashierMethod = "cash" | "bank_transfer";
export function readPos118CashierMethod(metadata: unknown, order: {id: string; updated_at: string; total: number}): Pos118CashierMethod | null {
  if (!metadata || typeof metadata !== "object") return null;
  const m = metadata as Record<string, unknown>;
  const value = m.pos118_qr_checkout;
  if (!value || typeof value !== "object" || m.payment_lock_status !== "pending_payment" || typeof m.payment_lock_updated_at !== "string") return null;
  const marker = value as Record<string, unknown>;
  if (marker.lock_revision !== m.payment_lock_updated_at || marker.order_id !== order.id ||
    marker.order_revision !== order.updated_at || Number(marker.total) !== order.total) return null;
  return marker.method === "cash" || marker.method === "bank_transfer" ? marker.method : null;
}
