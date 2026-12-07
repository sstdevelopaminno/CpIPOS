import {describe,it,expect} from "vitest";
import {parseRwTierSave,parseRwTiers} from "../../src/lib/retail-wholesale/tier-persistence";
import {buildRwTierSave,initialRwPricingDraft} from "../../src/lib/retail-wholesale/product-master-pricing";
import {mapCatalogRule,quoteCart} from "../../src/lib/retail-wholesale/sales-preview";
import {quoteRwCheckoutReadOnly,type RwQuotePolicy} from "../../src/lib/retail-wholesale/checkout-quote";
const t="00000000-0000-0000-0000-000000000001",b="00000000-0000-0000-0000-000000000011",id="00000000-0000-0000-0000-000000000041",req="00000000-0000-0000-0000-000000000042",p="00000000-0000-0000-0000-000000000043";
const revision="2026-12-05T00:00:00Z";
const tiers=[{minBaseUnits:6,unitPriceSatang:2300},{minBaseUnits:24,unitPriceSatang:2200},{minBaseUnits:48,unitPriceSatang:2050}];
const metadata={rw_price_tiers_v1:tiers,rw_wholesale_price:23,rw_wholesale_min_pieces:6,rw_pack_pieces:6,rw_carton_pieces:24};
const row={id,sku:"000456",name:"Synthetic tier product",price:25,metadata};
const policy:RwQuotePolicy={id:p,tenantId:t,branchId:b,revision:1,vat:{mode:"disabled",rateBps:0},maxDiscountBps:0};
describe("RW persisted tier contract",()=>{
 it("round trips every stored tier, sorts unsorted input and retains barcode",()=>{
  const rule=mapCatalogRule(row)!;
  expect(rule.sku).toBe("000456");
  expect(buildRwTierSave({...rule,revision},initialRwPricingDraft(rule))).toEqual({productId:id,revision,pack:6,carton:24,tiers});
  expect(parseRwTiers([...tiers].reverse(),2500)).toEqual(tiers);
 });
 it("rejects malformed, stale legacy projections or out-of-bounds persisted tiers without fallback",()=>{
  for(const invalid of [null,{},[{minBaseUnits:6,unitPriceSatang:2300,extra:1}],[{minBaseUnits:6,unitPriceSatang:2501}],[{minBaseUnits:6,unitPriceSatang:2300},{minBaseUnits:6,unitPriceSatang:2200}],[{minBaseUnits:6,unitPriceSatang:2000},{minBaseUnits:24,unitPriceSatang:2100}],[{minBaseUnits:6,unitPriceSatang:"2300"}]])expect(mapCatalogRule({...row,metadata:{...metadata,rw_price_tiers_v1:invalid}})).toBeNull();
  expect(mapCatalogRule({...row,metadata:{...metadata,rw_wholesale_price:24}})).toBeNull();
  expect(mapCatalogRule({...row,metadata:{...metadata,rw_pack_pieces:1.5}})).toBeNull();
  expect(()=>parseRwTierSave({productId:id,revision,pack:6,carton:24,tiers,tenantId:t})).toThrow();
 });
 it("uses the same boundary values as the SQL persistence fixture",()=>{
  const rule={...mapCatalogRule(row)!,revision};
  for(const [unit,quantity,total] of [["piece",5,12500],["pack",1,13800],["carton",1,52800],["carton",2,98400]] as const){
   const cart=[{productId:id,unit,quantity}];
   expect(quoteCart([rule],cart,"wholesale").totalMinor).toBe(total);
   const body={request_id:req,lines:[{product_id:id,unit,quantity,revision}],expected_minor:total,price_mode:"wholesale",tender:{cash_minor:total,transfer_minor:0,cash_received_minor:total,evidence_id:null},fiscal:{policy_id:p,revision:1,bill_discount:null,line_discounts:{}}};
   expect(quoteRwCheckoutReadOnly(body,{tenantId:t,branchId:b},[rule],policy)).toMatchObject({expectedMatches:true,checkoutEnabled:false,fiscal:{grandTotalMinor:total}});
   expect(()=>quoteRwCheckoutReadOnly(body,{tenantId:t,branchId:b},[{...rule,revision:"2026-12-05T00:01:00Z"}],policy)).toThrow("RW_CATALOG_CONFLICT");
  }
  expect(quoteCart([rule],[{productId:id,unit:"carton",quantity:2}],"retail").totalMinor).toBe(120000);
 });
});
