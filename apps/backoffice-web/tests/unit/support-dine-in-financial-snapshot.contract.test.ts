import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const sql = readFileSync(resolve(process.cwd(), "../../supabase/proposals/20261130_support_dine_in_financial_snapshot_review.sql"), "utf8");
describe("proposed dine-in financial snapshot hotfix", () => {
  it("separates same-product different-price legacy lines and binds inserted rows by price", () => {
    expect(sql).toContain("group by 1,2,3,5");
    expect(sql).not.toContain("max(nullif(value->>'unit_price'");
    expect(sql).toContain("oi.unit_price=ti.unit_price");
    expect(sql).toContain("ti.unit_price=i.unit_price");
    expect(sql).toContain("m.match_rank=1");
  });
  it("fails atomically if persisted items or totals differ and keeps native stock reconciliation", () => {
    expect(sql).toContain("DINE_IN_FINANCIAL_SNAPSHOT_MISMATCH:ITEM_SUBTOTAL");
    expect(sql).toContain("DINE_IN_FINANCIAL_SNAPSHOT_MISMATCH:GRAND_TOTAL");
    expect(sql.indexOf("DINE_IN_FINANCIAL_SNAPSHOT_MISMATCH:ITEM_SUBTOTAL")).toBeLessThan(sql.indexOf("update public.orders o set shift_id"));
    expect(sql).toContain("subtotal=v_persisted_subtotal");
    expect(sql).toContain("app.current_order_ingredient_requirements");
    expect(sql).toContain("DUPLICATE_NATIVE_CART_LINE_ID");
  });
});
