import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
const source=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
it("authorizes lookup before loading scoped product metadata and does not fall back to an approximate barcode",()=>{
  const lookup=source("app/api/pos/products/lookup/route.ts");
  expect(lookup.indexOf("await requireSuphalakWholesaleScope")).toBeLessThan(lookup.indexOf("const [exactResult"));
  expect(lookup).toContain('if (wholesale) requirePermission(scope,"sale:create")');
  expect(lookup).toContain('input.wholesale ? query.is("deleted_at",null)');
  expect(lookup).toContain("!wholesale && candidates.length === 0");
  expect(lookup).toContain("getSuphalakWholesalePrice(product.price, product.metadata, wholesaleQty)");
});
it("rejects cross-scope, native, edit, invalid shift and unsafe order mutations",()=>{
  const sale=source("app/api/pos/sales/route.ts");
  expect(sale).toContain('body.order_type === "takeaway" && body.native_mobile !== true');
  expect(sale).toContain('hasWholesaleSelection && (!scopedWholesalePricing || body.order_id || body.channel !== "walk_home")');
  expect(sale).toContain('requirePermission(scope,"sale:create")');
  expect(sale).toContain("scope.session.shift_id !== body.shift_id");
  expect(sale).toContain("hasWholesaleSelection || !latestOpenShift?.id");
  expect(sale).toContain("unit_price: validatedPrices.get(index) ??");
  expect(sale).toContain("requireAtomicOrder: hasWholesaleSelection");
  expect(sale).toContain("hasUnreleasedRwCheckout(body)");
});
it("rollout is dormant and uses one new scanner event, original checkout and distinct wholesale row",()=>{
  const scanner=source("components/pos/pos-general-sale-table-controller.tsx");
  const popup=source("components/pos/suphalak-wholesale-scan-dialog.ts");
  const sales=source("components/pos/pos-sales-module.tsx");
  expect(scanner).toContain("if (suphalakCounter && wholesaleUiEnabled)");
  expect(scanner).toContain("body.data.features?.suphalak_wholesale_checkout === true");
  expect(popup).toContain("dialog.showModal()");
  expect(popup).toContain("rw_price_mode=wholesale");
  expect(popup).toContain("if (busy || disposed) return");
  expect(sales).toContain('product.id + ":rw-wholesale"');
  expect(sales).toContain('rw_price_mode:"wholesale"');
  expect(sales).toContain("buildCheckoutSubmitPayload");
  expect(sales).toContain('isSuphalakCounterScope(posScope.tenantId, posScope.branchId)');
});
