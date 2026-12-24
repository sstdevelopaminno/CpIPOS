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
