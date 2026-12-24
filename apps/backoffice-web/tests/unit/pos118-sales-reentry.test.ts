import { describe, expect, it } from "vitest";
import { POS118_CHOICE_SCOPE } from "../../src/lib/pos/pos118-existing-choice";
import { resolvePos118SalesReentry } from "../../src/lib/pos/pos118-sales-reentry";
import { pos118ScopedTableLabel } from "../../src/lib/pos/pos118-zone-table-number";
import { renderKitchenTicketHtml } from "../../src/lib/printing/kitchen-ticket-html-template";

const scope = { tenantId: POS118_CHOICE_SCOPE.tenant_id, branchId: POS118_CHOICE_SCOPE.branch_id };
const tableId = "f0000000-0000-4000-8000-000000000001";
const otherTable = "f0000000-0000-4000-8000-000000000002";
const read = (data: Record<string, string> = {}) => (key: string) => ({
  pos_scope_v001: `${scope.tenantId}:${scope.branchId}`, ...data
})[key] ?? null;
const base = { exactStationEntry: true, scope, defaultMode: "home" as const, grants: { dine_in: true, takeaway: true } };

describe("POS118 scoped, authenticated sales re-entry", () => {
  it("resumes a selected dine-in table rather than the configured home preference", () => {
    expect(resolvePos118SalesReentry({ ...base, read: read({ pos_dine_in_selected_table_v001: tableId }) }))
      .toEqual({ mode: "dine_in", tableId });
  });
  it("recovers an existing dine-in order table when the selection pointer is absent", () => {
    expect(resolvePos118SalesReentry({ ...base, read: read({ pos_active_order_v001: JSON.stringify({ id: "order", order_no: "DIN-TEST", status: "queued", order_type: "dine_in", table_id: tableId }) }) }))
      .toEqual({ mode: "dine_in", tableId });
  });
  it("does not resume conflicting table identities or a revoked dine-in grant", () => {
    const selected = { pos_dine_in_selected_table_v001: tableId };
    expect(resolvePos118SalesReentry({ ...base, grants: { dine_in: false, takeaway: true }, read: read(selected) })).toBeNull();
    expect(resolvePos118SalesReentry({ ...base, read: read({ ...selected, pos_active_order_v001: JSON.stringify({ id: "order", order_no: "DIN-TEST", status: "queued", order_type: "dine_in", table_id: otherTable }) }) })).toBeNull();
    expect(resolvePos118SalesReentry({ ...base, read: read({ ...selected, pos_active_order_v001: JSON.stringify({ id: "order", order_no: "TA-TEST", status: "queued", order_type: "takeaway" }) }) })).toBeNull();
  });
  it.each([
    { exactStationEntry: false },
    { scope: { ...scope, tenantId: "other" } },
    { scope: { ...scope, branchId: "other" } }
  ])("does not affect other station, tenant or branch: %j", (override) => {
    expect(resolvePos118SalesReentry({ ...base, ...override, read: read({ pos_dine_in_selected_table_v001: tableId }) })).toBeNull();
  });
  it("does not trust an old scope or corrupted storage", () => {
    expect(resolvePos118SalesReentry({ ...base, read: read({ pos_scope_v001: "other:branch", pos_dine_in_selected_table_v001: tableId }) })).toBeNull();
    expect(resolvePos118SalesReentry({ ...base, read: read({ pos_active_order_v001: "invalid JSON" }) })).toBeNull();
  });
  it("preserves an authorized takeaway draft and ordinary entry without a table", () => {
    const cart = read({ pos_sales_cart_v012: '[{"product_id":"test"}]' });
    expect(resolvePos118SalesReentry({ ...base, defaultMode: "dine_in", read: cart })).toEqual({ mode: "home", tableId: null });
    expect(resolvePos118SalesReentry({ ...base, defaultMode: "dine_in", grants: { dine_in: true, takeaway: false }, read: cart })).toEqual({ mode: "dine_in", tableId: null });
    expect(resolvePos118SalesReentry({ ...base, defaultMode: "dine_in", read: read() })).toEqual({ mode: "dine_in", tableId: null });
  });
});

describe("POS118 print and cashier display numbering", () => {
  const restaurantScope = { tenant_id: scope.tenantId, branch_id: scope.branchId };
  const frontZone = "a33f7ef8-0b5a-4b31-bc19-4fa54e0566e9";
  const row = { table_code: "17", zone_id: frontZone, table_name: "หน้าร้าน" };
  it("matches Table Management (12, not the internal code 17) without mutating the source row", () => {
    expect(pos118ScopedTableLabel(restaurantScope, row)).toBe("12 · หน้าร้าน");
    expect(row.table_code).toBe("17");
    expect(pos118ScopedTableLabel(restaurantScope, { ...row, table_code: "11" })).toBe("6 · หน้าร้าน");
    expect(pos118ScopedTableLabel(restaurantScope, { ...row, table_code: "Za33f7ef8-13" })).toBe("13 · หน้าร้าน");
  });
  it("leaves other tenants and branches unchanged", () => {
    expect(pos118ScopedTableLabel({ ...restaurantScope, tenant_id: "other" }, row)).toBeNull();
    expect(pos118ScopedTableLabel({ ...restaurantScope, branch_id: "other" }, row)).toBeNull();
  });
  it.each([58, 80] as const)("prints the configured number on %imm kitchen tickets, preserving queue and round", paperWidthMm => {
    const html = renderKitchenTicketHtml({
      storeName: "Test", branchName: "Test", zoneName: "Kitchen", zoneCode: "002",
      queueNo: 5, roundNo: 1, orderNo: "DIN-TEST", orderType: "dine_in",
      tableLabel: pos118ScopedTableLabel(restaurantScope, row), ticketId: "ticket",
      eventType: "new", createdAtIso: "2026-12-25T02:35:24+07:00", paperWidthMm,
      items: [{ name: "ก๋วยเตี๋ยว", quantity: 1 }]
    });
    expect(html).toContain("12 · หน้าร้าน");
    expect(html).not.toContain("17 · หน้าร้าน");
    expect(html).toContain("DIN-TEST");
    expect(html).toContain("ก๋วยเตี๋ยว");
  });
});
