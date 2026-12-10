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
  it("requires the scoped database pricing query to re-read metadata and refuse pending products", () => {
    const route = readFileSync(new URL("../../src/app/api/pos/sales/route.ts", import.meta.url), "utf8");
    expect(route).toContain('.select("id,price,is_active,metadata")');
    expect(route).toContain('if (isPendingOpeningValuation(row.metadata))');
    expect(route).toContain('code: "RW_OPENING_VALUATION_INCOMPLETE"');
    expect(route).toContain('rw_opening_valuation_status: isPendingOpeningValuation(row.metadata)');
  });
  it("keeps Windows live order and payment sync disabled until an authenticated replay contract exists", () => {
    const route = readFileSync(new URL("../../src/app/api/windows-runtime/v1/sync/status/route.ts", import.meta.url), "utf8");
    expect(route).toContain('live_order_sync: "not_enabled_yet"');
    expect(route).toContain('live_payment_sync: "not_enabled_yet"');
  });
});
