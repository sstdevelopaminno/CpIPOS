import {describe,it,expect} from "vitest";
import {quoteRwPromotionCart,validateRwPromotionRules,type RwPromotionRule} from "../../src/lib/retail-wholesale/promotion-pricing";
const productId="00000000-0000-0000-0000-000000000041";
const product={id:productId,sku:"000456",name:"Fixture",retailMinor:2500,wholesaleMinor:2300,minimum:6,pack:6,carton:24,tiers:[{minBaseUnits:6,unitPriceSatang:2300},{minBaseUnits:24,unitPriceSatang:2200},{minBaseUnits:48,unitPriceSatang:2050}]};
const rule:RwPromotionRule={id:"quantity",productId,groupId:null,mode:"wholesale",minimumBaseUnits:24,priority:100,startsAt:"2026-12-01T00:00:00Z",endsAt:"2027-01-01T00:00:00Z",benefit:{kind:"percent",bps:500}};
const vip:RwPromotionRule={...rule,id:"vip",groupId:"vip",priority:200,benefit:{kind:"unit_price",unitMinor:1950}};
const base={rules:[product],cart:[{productId,unit:"carton",quantity:2}] as const,mode:"wholesale" as const,promotions:[rule,vip],context:{asOf:"2026-12-05T00:00:00Z",groupId:null as string|null},vat:{mode:"disabled" as const,rateBps:0 as const},maxDiscountBps:10000};
function quote(changes:Partial<Parameters<typeof quoteRwPromotionCart>[0]>={}){return quoteRwPromotionCart({...base,cart:[...base.cart],...changes});}
describe("RW promotion and customer group candidate",()=>{
 it("selects quantity discount after unit conversion and does not stack with a higher-priority group price",()=>{
  expect(quote().lines[0]).toMatchObject({baseQuantity:48,unitPriceSatang:2050,promotionId:"quantity",promotionMinor:4920,netMinor:93480});
  const q=quote({context:{...base.context,groupId:"vip"}});
  expect(q.lines[0]).toMatchObject({promotionId:"vip",promotionMinor:4800,netMinor:93600});
  expect(q.fiscal).toMatchObject({subtotalMinor:98400,discountMinor:4800,grandTotalMinor:93600});
  expect(q.checkoutEnabled).toBe(false);
 });
 it("prioritizes explicit priority, then savings, then stable ID independent of rule order",()=>{
  const a={...vip,id:"a",priority:100,groupId:null},z={...rule,id:"z"},b={...rule,id:"b"};
  expect(quote({promotions:[a,z,b]}).lines[0].promotionId).toBe("b");
  expect(quote({promotions:[b,z,a]}).lines[0].promotionId).toBe("b");
  expect(quote({promotions:[{...a,priority:101},b]}).lines[0].promotionId).toBe("a");
 });
 it("excludes ineligible group, date, quantity, mode, and price increases",()=>{
  expect(quote({promotions:[vip]}).lines[0].promotionId).toBeNull();
  expect(quote({context:{...base.context,asOf:rule.endsAt}}).fiscal.discountMinor).toBe(0);
  expect(quote({context:{...base.context,asOf:rule.startsAt}}).fiscal.discountMinor).toBe(4920);
  expect(quote({cart:[{productId,unit:"pack",quantity:1}]}).fiscal.discountMinor).toBe(0);
  expect(quote({mode:"retail"}).fiscal.grandTotalMinor).toBe(120000);
  expect(quote({promotions:[{...vip,groupId:null,benefit:{kind:"unit_price",unitMinor:2100}}]}).fiscal.discountMinor).toBe(0);
 });
 it("rounds in satang, applies VAT after promotion, and enforces authorized discount limit",()=>{
  const q=quote({vat:{mode:"exclusive",rateBps:700}});
  expect(q.fiscal).toMatchObject({discountMinor:4920,netBeforeTaxMinor:93480,vatMinor:6544,grandTotalMinor:100024});
  expect(()=>quote({maxDiscountBps:499})).toThrow("RW_PROMOTION_DISCOUNT_LIMIT");
  expect(quote({maxDiscountBps:500}).fiscal.discountMinor).toBe(4920);
  expect(quote({cart:[{productId,unit:"piece",quantity:1}],promotions:[{...rule,minimumBaseUnits:1,benefit:{kind:"percent",bps:1}}]}).fiscal.discountMinor).toBe(0);
 });
 it("rejects duplicate IDs, unknown fields, invalid dates, free prices and invalid rates",()=>{
  for(const invalid of [[rule,rule],[{...rule,extra:true}],[{...rule,startsAt:rule.endsAt}],[{...rule,startsAt:"2026-02-30T00:00:00Z"}],[{...rule,benefit:{kind:"unit_price",unitMinor:0}}],[{...rule,benefit:{kind:"percent",bps:10000}}],[{...rule,priority:-1}],[{...rule,minimumBaseUnits:1.5}]])expect(()=>validateRwPromotionRules(invalid)).toThrow();
 });
});
