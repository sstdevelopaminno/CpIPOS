import { describe, expect, it } from "vitest";
import { prepareFoodTicketDocument, persistedFoodTicketLines } from "../../src/lib/custom-restaurant/food-ticket-document";
const row = { id: "row1", productId: "menu1", name: "ก๋วยเตี๋ยว", quantity: 1, note: "<script>ไม่ใส่ผัก</script>",
  requiresChoice: true, requiresVariant: true, choice: { priceKind: "special", portions: [{ ingredientId: "i", name: "เส้นเล็ก", portionCount: 2 }] } };
const doc = (current: unknown, previous: unknown = []) => prepareFoodTicketDocument({ current, previous, orderNo: "DIN-001", orderType: "dine_in", tableName: "4", revision: 2, paperWidthMm: 80 });
describe("persisted CUSTOM restaurant preparation slips", () => {
  it("prints only food detail with special and selected portions, escapes markup", () => {
    const result = doc([row])!;
    expect(result.payloadText).toContain("1 x ก๋วยเตี๋ยว (พิเศษ)");
    expect(result.payloadText).toContain("เส้นเล็ก x 2");
    expect(result.payloadHtml).toContain("&lt;script&gt;");
    expect(result.payloadHtml).not.toContain("<script>");
    expect(result.payloadText).not.toContain("OPEN_CASH_DRAWER");
  });
  it("ignores temporary order row ids and prints only added or cancelled portions", () => {
    expect(doc([{ ...row, id: "replacement" }], [row])).toBeNull();
    expect(doc([{ ...row, quantity: 3 }], [row])?.delta.additions[0].quantity).toBe(2);
    expect(doc([], [row])?.delta.cancellations[0].quantity).toBe(1);
  });
  it("fails closed if special or configured selections lack structured committed metadata", () => {
    expect(() => persistedFoodTicketLines([{ ...row, choice: null }])).toThrow();
    expect(() => persistedFoodTicketLines([{ ...row, choice: { priceKind: "special", portions: [] } }])).toThrow();
  });
});
