import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isPendingOpeningValuation } from "@/lib/retail-wholesale/opening-valuation-guard";

describe("RW authoritative product valuation marker (candidate)", () => {
  it("detects pending cost from database metadata without treating absence as a verified cost", () => {
    expect(isPendingOpeningValuation({rw_opening_valuation_status:"pending_cost"})).toBe(true);
    for (const metadata of [null, undefined, {}, {rw_opening_valuation_status:"valued"}, [], "pending_cost"]) {
      expect(isPendingOpeningValuation(metadata)).toBe(false);
    }
  });
  it("retains the candidate SQL order-item quarantine while shared sale paths remain protected", () => {
    const sql = readFileSync(new URL("../../../../docs/sql/rw-quantity-only-opening-candidate.sql", import.meta.url), "utf8");
    expect(sql).toContain("create trigger trg_rw_pending_opening_order_item before insert or update on public.order_items");
    expect(sql).toContain("RELEASE BLOCKER");
  });
  it("shows pending-cost physical stock as not sellable for every inventory viewer", () => {
    const ui = readFileSync(new URL("../../src/components/pos-preview/stock-products-table.tsx", import.meta.url), "utf8");
    expect(ui).toContain('retailWholesale&&item.rw_opening_cost_pending?{label:th?"รอต้นทุน · ยังไม่พร้อมขาย":"Pending cost · not sellable"');
    expect(ui).toContain("stock is branch on-hand quantity");
    expect(ui).not.toContain("stock is branch sellable quantity");
  });
  it("keeps Windows live order and payment sync disabled until an authenticated replay contract exists", () => {
    const route = readFileSync(new URL("../../src/app/api/windows-runtime/v1/sync/status/route.ts", import.meta.url), "utf8");
    expect(route).toContain('live_order_sync: "not_enabled_yet"');
    expect(route).toContain('live_payment_sync: "not_enabled_yet"');
  });
});
