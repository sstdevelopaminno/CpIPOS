import {describe,it,expect} from "vitest";
import {parseRwPromotionConfig,parseRwPromotionQuoteRequest,quoteRwPersistedPromotion} from "../../src/lib/retail-wholesale/promotion-persistence";
import type {RwQuotePolicy} from "../../src/lib/retail-wholesale/checkout-quote";
const t="00000000-0000-0000-0000-000000000001",b="00000000-0000-0000-0000-000000000011",p="00000000-0000-0000-0000-000000000041",m="00000000-0000-0000-0000-000000000c01",req="00000000-0000-0000-0000-000000000c10",policyId="00000000-0000-0000-0000-0000000009a1";
const revision="2026-12-05T00:00:00Z";
const product={id:p,sku:"000456",name:"Fixture",retailMinor:2500,wholesaleMinor:2300,minimum:6,pack:6,carton:24,revision,tiers:[{minBaseUnits:6,unitPriceSatang:2300},{minBaseUnits:24,unitPriceSatang:2200},{minBaseUnits:48,unitPriceSatang:2050}]};
const general={id:"bulk",productId:p,groupId:null,mode:"wholesale",minimumBaseUnits:24,priority:100,startsAt:"2026-12-01T00:00:00Z",endsAt:"2027-01-01T00:00:00Z",benefit:{kind:"percent",bps:500}};
const vip={...general,id:"vip",groupId:"vip",priority:200,benefit:{kind:"unit_price",unitMinor:1950}};
const config={revision:1,groups:[{id:"vip",name:"VIP"}],members:[{memberId:m,groupId:"vip"}],promotions:[general,vip]};
const checkout={request_id:req,lines:[{product_id:p,unit:"carton",quantity:2,revision}],expected_minor:98400,price_mode:"wholesale",tender:{cash_minor:98400,transfer_minor:0,cash_received_minor:98400,evidence_id:null},fiscal:{policy_id:policyId,revision:1,bill_discount:null,line_discounts:{}}};
const request={checkout,memberId:m,promotionRevision:1};
const policy:RwQuotePolicy={id:policyId,tenantId:t,branchId:b,revision:1,vat:{mode:"exclusive",rateBps:700},maxDiscountBps:1000};
const context={revision:1,memberId:m,groupId:"vip",promotions:[general,vip],asOf:"2026-12-05T00:00:00Z"};
describe("RW persisted promotion config and authorized quote",()=>{
 it("round trips group membership and rules; rejects duplicate or dangling references",()=>{
  expect(parseRwPromotionConfig(config)).toEqual(config);
  for(const invalid of [{...config,groups:[]},{...config,members:[...config.members,...config.members]},{...config,groups:[...config.groups,{id:"other",name:"vip"}]},{...config,promotions:[{...vip,productId:"wrong"}]},{...config,tenantId:t}])expect(()=>parseRwPromotionConfig(invalid)).toThrow();
 });
 it("uses only database group, time and rule revision; computes VAT after chosen promotion",()=>{
  const q=quoteRwPersistedPromotion(request,{tenantId:t,branchId:b},[product],policy,context);
  expect(q).toMatchObject({memberId:m,groupId:"vip",promotionRevision:1,checkoutEnabled:false,stockReserved:false,readOnly:true,expectedMatches:false,fiscal:{subtotalMinor:98400,discountMinor:4800,netBeforeTaxMinor:93600,vatMinor:6552,grandTotalMinor:100152}});
  expect(quoteRwPersistedPromotion({...request,memberId:null},{tenantId:t,branchId:b},[product],policy,{...context,memberId:null,groupId:null,promotions:[general]}).fiscal.discountMinor).toBe(4920);
 });
 it("rejects browser-supplied privileges, stacking, stale revision and scope mismatch",()=>{
  for(const invalid of [{...request,groupId:"vip"},{...request,asOf:context.asOf},{...request,promotions:[vip]},{...request,checkout:{...checkout,fiscal:{...checkout.fiscal,bill_discount:{kind:"percent",bps:100}}}}])expect(()=>parseRwPromotionQuoteRequest(invalid)).toThrow();
  for(const bad of [{...context,revision:2},{...context,memberId:null}])expect(()=>quoteRwPersistedPromotion(request,{tenantId:t,branchId:b},[product],policy,bad)).toThrow("RW_PROMOTION_CONFLICT");
  expect(()=>quoteRwPersistedPromotion(request,{tenantId:b,branchId:b},[product],policy,context)).toThrow("RW_FISCAL_POLICY_CONFLICT");
  expect(()=>quoteRwPersistedPromotion(request,{tenantId:t,branchId:b},[{...product,revision:"changed"}],policy,context)).toThrow("RW_CATALOG_CONFLICT");
  expect(()=>quoteRwPersistedPromotion(request,{tenantId:t,branchId:b},[product],{...policy,maxDiscountBps:1},context)).toThrow("RW_PROMOTION_DISCOUNT_LIMIT");
 });
});
