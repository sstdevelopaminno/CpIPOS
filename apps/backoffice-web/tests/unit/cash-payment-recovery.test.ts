import { describe, expect, it } from "vitest";
import { canRecoverCashBill, isCashBillConflict } from "../../src/components/pos/features/cash-payment-recovery";
const bill = {
  session: { order_id: "test-order", table_id: "test-table", status: "pending_payment", closed_at: null },
  order: { id: "test-order", table_id: "test-table", status: "queued", subtotal: 120, total_amount: 110, discount_amount: 10, gp_amount: 0, tax_total: 0 },
  items: [{ quantity: 1, line_total: 50 }, { quantity: 1, line_total: 70 }, { quantity: 0, line_total: 0 }],
  payments: []
};
const check = (b: Parameters<typeof canRecoverCashBill>[0], cache = "miss") => canRecoverCashBill(b, "test-order", "test-table", cache);
describe("cash payment conflict recovery", () => {
  it("allows review of an unpaid fresh matching order only", () => {
    expect(check(bill)).toBe(true);
    expect(check(bill, "stale")).toBe(false);
    expect(check({...bill, payments: [{amount:110}]})).toBe(false);
    expect(check({...bill, order: {...bill.order, id:"other"}})).toBe(false);
    expect(check({...bill, order: {...bill.order, status:"completed"}})).toBe(false);
  });
  it("rejects financial mismatches or missing authoritative amounts", () => {
    expect(check({...bill, order: {...bill.order, subtotal:140}})).toBe(false);
    expect(check({...bill, order: {...bill.order, total_amount:130}})).toBe(false);
    expect(check({...bill, order: {...bill.order, subtotal:null}})).toBe(false);
    expect(check({...bill, items:[]})).toBe(false);
  });
  it("does not treat timeouts or unknown payment outcomes as safe conflicts", () => {
    expect(isCashBillConflict("payment_financial_review_required")).toBe(true);
    expect(isCashBillConflict("payment_total_mismatch")).toBe(true);
    expect(isCashBillConflict("payment_tx_timeout")).toBe(false);
    expect(isCashBillConflict("order_already_paid")).toBe(false);
  });
});
