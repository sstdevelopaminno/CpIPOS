import { describe, expect, it } from "vitest";
import { tableQrVariantKey, tableQrProductId, tableQrProductQuantity, tableQrLineQuantity, aggregateTableQrProductQuantities } from "../../src/lib/pos/table-qr-cart-variants";
import { isPos118RestaurantBranch } from "../../src/lib/pos/pos118-restaurant-presentation";
import { POS118_CHOICE_SCOPE } from "../../src/lib/pos/pos118-existing-choice";
describe("POS118 customer variant cart",()=>{
  it("scopes the new presentation to the exact resolved branch",()=>{
    expect(isPos118RestaurantBranch(POS118_CHOICE_SCOPE)).toBe(true);
    expect(isPos118RestaurantBranch({...POS118_CHOICE_SCOPE,branch_id:"other"})).toBe(false);
    expect(isPos118RestaurantBranch({...POS118_CHOICE_SCOPE,tenant_id:"other"})).toBe(false);
  });
  it("deduplicates only identical choices, keeps separate noodles as separate lines",()=>{
    const a = tableQrVariantKey("p",["small"]);
    const b = tableQrVariantKey("p",["large"]);
    expect(a).not.toBe(b);
    expect(tableQrVariantKey("p",["large","small","small"])).toBe(tableQrVariantKey("p",["small","large"]));
    expect(tableQrProductId(a)).toBe("p");
    expect(tableQrProductId("legacy")).toBe("legacy");
    const cart = {[a]:2,[b]:1,other:9};
    expect(tableQrProductQuantity(cart,"p")).toBe(3);
    expect(tableQrLineQuantity(cart,b,1,3)).toBe(1);
    expect(tableQrLineQuantity(cart,b,-1,3)).toBe(0);
    expect(tableQrLineQuantity({legacy:1},"legacy",1,2)).toBe(2);
  });
  it("adds several identical bowls together within aggregate stock limits",()=>{
    const a=tableQrVariantKey("p",["small"]);
    const b=tableQrVariantKey("p",["large"]);
    expect(tableQrLineQuantity({},a,3,99)).toBe(3);
    expect(tableQrLineQuantity({[b]:2},a,4,5)).toBe(3);
    expect(tableQrLineQuantity({[a]:98},a,5,99)).toBe(99);
  });
  it("aggregates stock checking without collapsing order lines",()=>{
    const items=[{product_id:"p",quantity:2},{product_id:"p",quantity:1},{product_id:"q",quantity:2}];
    expect(aggregateTableQrProductQuantities(items)).toEqual([{product_id:"p",quantity:3},{product_id:"q",quantity:2}]);
    expect(items).toHaveLength(3);
  });
});
