import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {rwCountedStockDelta} from "@/lib/retail-wholesale/counted-stock";
import {rwProductNamePattern} from "@/lib/retail-wholesale/name-search";
const read = (path: string) => readFileSync(new URL("../../src/" + path, import.meta.url), "utf8");

describe("RW stock quantity editing", () => {
  it("calculates an audited delta rather than writing an absolute stock number", () => {
    expect(rwCountedStockDelta("12", 10)).toBe(2);
    expect(rwCountedStockDelta("4", 10)).toBe(-6);
    expect(rwCountedStockDelta("0", 10)).toBe(-10);
    expect(rwCountedStockDelta("10", 10)).toBe(0);
    for (const v of ["", "-1", "1.5", "1000000000"]) expect(rwCountedStockDelta(v, 10)).toBeNaN();
    expect(rwCountedStockDelta("5", null)).toBeNaN();
    expect(rwCountedStockDelta("5", 1.5)).toBeNaN();
  });
  it("does not reuse an optimistic stock value when the server balance returns to an old number", () => {
    const popup = read("components/pos-preview/rw-product-popup.tsx");
    const adjustment = read("components/pos-preview/rw-branch-stock-adjustment.tsx");
    expect(popup).not.toContain("stockResult");
    expect(popup).toContain("stockChoice=initialProduct?.is_active===true?{...initialProduct,is_active:true}:null");
    expect(popup).toContain("onReconciled={()=>refreshStock(()=>router.refresh())}");
    expect(popup).toContain("disabled={locked||categoryBusy||imageBusy||stockRefreshing}");
    expect(adjustment).toContain("else if(onReconciled)onReconciled();else router.refresh()");
  });
  it("uses the existing session adjustment endpoint and locks the exact product", () => {
    const ui = read("components/pos-preview/rw-branch-stock-adjustment.tsx");
    expect(ui).toContain("rwCountedStockDelta(quantity,stock)");
    expect(ui).toContain("selected.id===preferred?.id");
    expect(ui).toContain("/api/backoffice/rw-live-branch-stock/session");
    expect(ui).toContain("requestId:pending.id");
    expect(read("components/pos-preview/stock-products-table.tsx")).toContain("stockAdjustmentEnabled={canManageCatalog&&rwBranchStockEnabled&&!rwDataIncomplete&&!rwAtomicUat}");
  });
});

describe("RW cashier product-name mode", () => {
  it("preserves Thai and English text and escapes query wildcards", () => {
    expect(rwProductNamePattern(" รสดี ")).toBe("%รสดี%");
    expect(rwProductNamePattern("UFM")).toBe("%UFM%");
    expect(rwProductNamePattern("50%_A")).toBe("%50\\%\\_A%");
    expect(rwProductNamePattern("a")).toBeNull();
    expect(rwProductNamePattern("a".repeat(81))).toBeNull();
  });
  it("requires server-derived tenant/branch and active RW scope, with bounded results", () => {
    const route = read("app/api/pos/products/rw-name-search/route.ts");
    for (const marker of ['requirePosSession()', 'requirePermission(scope, "sales:enter")', 'mode !== "retail_wholesale"', '.eq("tenant_id", tenantId)', '.eq("branch_id", branchId)', '.eq("is_active", true)', '.is("deleted_at", null)', '.limit(21)']) expect(route).toContain(marker);
  });
  it("keeps the HID path separate and validates selected identity against the exact lookup", () => {
    const ui = read("components/pos/pos-general-sale-table-controller.tsx");
    expect(ui).toContain("if (rwNameMode && active === scannerInput) return;");
    expect(ui).toContain("if (rwNameMode) { resetNameResults();");
    expect(ui).toContain("asciiKeyFromScannerCode(event.code, event.key, event.shiftKey)");
    expect(ui).toContain("expectedProductId && product.id !== expectedProductId");
    expect(ui).toContain("void submitScan(product.sku, status, input, submit, undefined, undefined, false, product.id)");
  });
});
