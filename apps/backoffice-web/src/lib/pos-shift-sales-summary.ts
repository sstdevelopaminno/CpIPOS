/**
 * Shared read-only shift reconciliation for history and the close receipt.
 * Payments are linked through orders.shift_id, NOT payments.shift_id: legacy and
 * current POS payment writers commonly leave payments.shift_id null.
 */
export type ShiftSalesOrder = {
  id: string;
  status: string;
  total_amount: number | null;
  grand_total: number | null;
  created_at: string | null;
};

export type ShiftSalesPayment = {
  order_id: string | null;
  method: string;
  amount: number | null;
  created_at: string | null;
  status?: string | null;
};

function money(value: unknown) {
  const result = Number(value ?? 0);
  return Number.isFinite(result) ? result : 0;
}

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function inShiftWindow(createdAt: string | null, openedAt: string, endAt: Date) {
  if (!createdAt) return true;
  const created = new Date(createdAt);
  const opened = new Date(openedAt);
  if (!Number.isFinite(created.getTime()) || !Number.isFinite(opened.getTime())) return false;
  return created.getTime() >= opened.getTime() && created.getTime() <= endAt.getTime();
}

export function calculateShiftSalesSummary(args: {
  orders: ShiftSalesOrder[];
  payments: ShiftSalesPayment[];
  openedAt: string;
  endAt: Date;
}) {
  const summary = {
    order_count: 0,
    cancelled_order_count: 0,
    sales_total: 0,
    cash_total: 0,
    transfer_total: 0
  };
  const paidOrderIds = new Set<string>();
  for (const order of args.orders) {
    if (!inShiftWindow(order.created_at, args.openedAt, args.endAt)) continue;
    summary.order_count += 1;
    if (order.status === "cancelled") {
      summary.cancelled_order_count += 1;
    } else if (order.status === "completed") {
      paidOrderIds.add(order.id);
      summary.sales_total += money(order.grand_total ?? order.total_amount);
    }
  }
  for (const payment of args.payments) {
    // Do not count voided/unpaid orders or unconfirmed payments in the close receipt.
    if (!payment.order_id || !paidOrderIds.has(payment.order_id)) continue;
    if (payment.status !== undefined && payment.status !== "paid") continue;
    if (!inShiftWindow(payment.created_at, args.openedAt, args.endAt)) continue;
    if (payment.method === "cash") summary.cash_total += money(payment.amount);
    if (payment.method === "bank_transfer") summary.transfer_total += money(payment.amount);
  }
  return {
    order_count: summary.order_count,
    cancelled_order_count: summary.cancelled_order_count,
    sales_total: roundMoney(summary.sales_total),
    cash_total: roundMoney(summary.cash_total),
    transfer_total: roundMoney(summary.transfer_total)
  };
}


/** Use the same completed-order and time-window rules as the cash summary.
 * Keep separate price points for a product, including fractional quantities.
 * Line totals are recorded amounts, not a reconstruction of order discounts.
 */
export function shiftCompletedOrderIds(orders: ShiftSalesOrder[], openedAt: string, endAt: Date): string[] {
  return orders.filter(order => order.status === "completed" && inShiftWindow(order.created_at, openedAt, endAt)).map(order => order.id);
}

export type ShiftProductLine = {
  order_id: string;
  product_id: string | null;
  name: string | null;
  quantity: number | null;
  unit_price: number | null;
  line_total: number | null;
};

export function summarizeShiftProducts(items: ShiftProductLine[], completedIds: readonly string[]) {
  const allowed = new Set(completedIds);
  const groups = new Map<string, { name: string; quantity: number; unitPrice: number; total: number }>();
  for (const item of items) {
    if (!allowed.has(item.order_id)) continue;
    const name = String(item.name ?? item.product_id ?? "Item").trim() || "Item";
    const price = money(item.unit_price);
    const key = JSON.stringify([item.product_id, name, price]);
    const row = groups.get(key) ?? { name, quantity: 0, unitPrice: price, total: 0 };
    row.quantity += money(item.quantity);
    row.total += money(item.line_total);
    groups.set(key, row);
  }
  return [...groups.values()].map(row => ({ ...row, quantity: Number(row.quantity.toFixed(6)), total: roundMoney(row.total) }))
    .sort((a,b) => a.name.localeCompare(b.name) || a.unitPrice-b.unitPrice);
}
