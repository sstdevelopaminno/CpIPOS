import { describe, expect, it } from "vitest";
import { canDisplayTableTransfer, publicTableImageUrl, readPos118CashierMethod } from "@/lib/pos/table-qr-checkout-policy";
import { isPos118RestaurantBranch } from "@/lib/pos/pos118-restaurant-presentation";
import { POS118_CHOICE_SCOPE } from "@/lib/pos/pos118-existing-choice";

describe("table QR transfer instructions", () => {
  const locked = { tableStatus: "pending_payment", sessionStatus: "pending_payment", orderStatus: "queued",
    total: 170, paid: 0, hasPayment: false, hasPendingReview: false };
  it("requires staff payment lock and an unpaid reviewed bill", () => {
    expect(canDisplayTableTransfer(locked)).toBe(true);
    for (const patch of [
      { tableStatus: "ordering" }, { sessionStatus: "ordering" }, { orderStatus: "completed" },
      { orderStatus: "cancelled" }, { orderStatus: "paid" }, { paid: 10 },
      { hasPayment: true }, { hasPendingReview: true }, { total: 0 }, { total: NaN }
    ]) expect(canDisplayTableTransfer({ ...locked, ...patch })).toBe(false);
  });
  it("binds explicit cashier method to the same payment lock, order revision and amount", () => {
    const order={id:"order-1",updated_at:"revision-1",total:170};
    const metadata={payment_lock_status:"pending_payment",payment_lock_updated_at:"lock-1",pos118_qr_checkout:{method:"bank_transfer",lock_revision:"lock-1",order_id:"order-1",order_revision:"revision-1",total:170}};
    expect(readPos118CashierMethod(metadata,order)).toBe("bank_transfer");
    expect(readPos118CashierMethod({...metadata,payment_lock_updated_at:"lock-2"},order)).toBeNull();
    expect(readPos118CashierMethod(metadata,{...order,total:180})).toBeNull();
    expect(readPos118CashierMethod(metadata,{...order,id:"other"})).toBeNull();
    expect(readPos118CashierMethod(metadata,{...order,updated_at:"revision-2"})).toBeNull();
  });
  it("rejects unsafe image schemes and preserves configured secure images", () => {
    expect(publicTableImageUrl("https://example.com/qr.png")).toBe("https://example.com/qr.png");
    expect(publicTableImageUrl("data:image/png;base64,abcd")).toBe("data:image/png;base64,abcd");
    for (const url of ["javascript:alert(1)", "//other.test/logo", "http://example.com/logo", "data:image/svg+xml;base64,abcd", "https://user:pass@example.com/qr"]) expect(publicTableImageUrl(url)).toBeNull();
  });
  it("does not enable the pilot for another tenant or branch", () => {
    expect(isPos118RestaurantBranch(POS118_CHOICE_SCOPE)).toBe(true);
    expect(isPos118RestaurantBranch({ ...POS118_CHOICE_SCOPE, branch_id: "other" })).toBe(false);
    expect(isPos118RestaurantBranch({ ...POS118_CHOICE_SCOPE, tenant_id: "other" })).toBe(false);
  });
});
