import {describe,it,expect} from "vitest";
import {parseRwPriceConfig,mergeRwPriceConfig,hasUnreleasedRwCheckout} from "../../src/lib/retail-wholesale/canonical-boundary";
const config={productId:"00000000-0000-0000-0000-000000000041",revision:"2026-11-29T00:00:00Z",wholesaleMinor:400,minimum:6,pack:3,carton:12};
describe("canonical RW release boundary",()=>{
 it("preserves legacy checkout, tender, member and discount payloads",()=>{for(const p of [{items:[{product_id:config.productId,quantity:1,unit_price:5}],discount_amount:0,member_code:"M"},{payment_lines:[{method:"cash",amount:5}],cash_received:10},null])expect(hasUnreleasedRwCheckout(p)).toBe(false);});
 it("blocks reserved extensions before they can be silently ignored",()=>{for(const p of [{rw_checkout:{}},{items:[{rw_unit:"carton"}]},{payment_lines:[{rw_credit_terms:{}}]}])expect(hasUnreleasedRwCheckout(p)).toBe(true);});
 it("preserves unrelated product metadata and exact pricing",()=>expect(mergeRwPriceConfig({rw_online_price:7,other:true},5,parseRwPriceConfig(config))).toEqual({rw_online_price:7,other:true,rw_wholesale_price:4,rw_wholesale_min_pieces:6,rw_pack_pieces:3,rw_carton_pieces:12}));
 it("rejects guessed or mismatched settings and scope overrides",()=>{for(const p of [{...config,minimum:null},{...config,pack:1.5},{...config,tenantId:"x"},{...config,carton:0}])expect(()=>parseRwPriceConfig(p)).toThrow();expect(()=>mergeRwPriceConfig({},3,parseRwPriceConfig(config))).toThrow();});
});
