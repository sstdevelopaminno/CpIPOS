// A refresh is read-only; never retry or infer payment success from a conflict.
type Snapshot = {
  session: { order_id: string | null; table_id: string; status: string; closed_at: string | null } | null;
  order: { id: string; table_id: string | null; status: string; subtotal?: number | null; total_amount?: number; discount_amount?: number | null; gp_amount?: number | null; tax_total?: number | null } | null;
  items: Array<{ quantity: number; line_total: number }>;
  payments: unknown[];
};
export function isCashBillConflict(code?: string) {
  return code === "payment_financial_review_required" || code === "payment_total_mismatch";
}
export function canRecoverCashBill(snapshot: Snapshot, expectedOrder: string, expectedTable: string, cacheSource: string | null) {
  const { session, order, items, payments } = snapshot;
  if (cacheSource !== "miss" || !session || !order || session.closed_at || session.order_id !== expectedOrder ||
      session.table_id !== expectedTable || order.id !== expectedOrder || order.table_id !== expectedTable ||
      !["open", "ordering", "pending_payment"].includes(session.status) || order.status !== "queued" ||
      !Array.isArray(payments) || payments.length !== 0 || !Array.isArray(items) || !items.some(i => Number(i.quantity) > 0)) return false;
  const required = [order.subtotal, order.total_amount];
  if (required.some(v => v == null || !Number.isFinite(Number(v)))) return false;
  const amounts = [order.discount_amount ?? 0, order.gp_amount ?? 0, order.tax_total ?? 0];
  if (amounts.some(v => !Number.isFinite(Number(v)))) return false;
  const cents = (v: unknown) => Math.round(Number(v) * 100);
  if (items.some(i => !Number.isFinite(Number(i.quantity)) || !Number.isFinite(Number(i.line_total)) || Number(i.quantity) < 0)) return false;
  const sum = items.filter(i => Number(i.quantity) > 0).reduce((n, i) => n + cents(i.line_total), 0);
  return sum === cents(order.subtotal) && cents(order.total_amount) >= 0 &&
    cents(order.total_amount) === sum - cents(amounts[0]) - cents(amounts[1]) + cents(amounts[2]);
}
