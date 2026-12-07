import {describe,it,expect} from "vitest";
import {buildRwCheckoutIntent,parseRwCheckoutRequest,classifyRwCheckoutBoundary} from "../../src/lib/retail-wholesale/checkout-request";
const id="00000000-0000-0000-0000-000000000041",request="00000000-0000-0000-0000-000000000042",policy="00000000-0000-0000-0000-000000000043";
const body={request_id:request,lines:[{product_id:id,unit:"carton",quantity:1,revision:"2026-12-03T05:00:00.123456Z"}],expected_minor:2160,price_mode:"wholesale",tender:{cash_minor:1160,transfer_minor:1000,cash_received_minor:2000,evidence_id:"00000000-0000-0000-0000-000000000044"},fiscal:{policy_id:policy,revision:1,bill_discount:{kind:"percent",bps:1000},line_discounts:{}}};
describe("RW dormant checkout request",()=>{
 it("maps lab unit, revision, fiscal and tender without scope or authoritative prices",()=>{
  const parsed=parseRwCheckoutRequest(body);
  expect(parsed).toEqual(body);
  expect(buildRwCheckoutIntent({requestId:request,rules:[{id,sku:"S",name:"Item",retailMinor:500,wholesaleMinor:400,minimum:6,pack:null,carton:6,revision:body.lines[0].revision}],cart:[{productId:id,unit:"carton",quantity:1}],priceMode:"wholesale",expectedMinor:2160,tender:parsed.tender,fiscal:parsed.fiscal})).toEqual(body);
 });
 it("rejects spoofed scope, prices, tax, provider flags and invalid revisions or duplicates",()=>{
  for(const v of [{...body,tenant_id:id},{...body,lines:[{...body.lines[0],unit_price:1}]},{...body,fiscal:{...body.fiscal,vat_rate:7}},{...body,tender:{...body.tender,verified:true}},{...body,lines:[body.lines[0],body.lines[0]]},{...body,lines:[{...body.lines[0],revision:"invalid"}]},{...body,tender:{...body.tender,cash_minor:1159}},{...body,tender:{...body.tender,evidence_id:null}},{...body,fiscal:{...body.fiscal,line_discounts:{[request]:{kind:"amount",minor:1}}}}])expect(()=>parseRwCheckoutRequest(v)).toThrow();
 });
 it("does not treat denial, timeout or unexpected success as completed checkout",()=>{
  expect(classifyRwCheckoutBoundary(503,{data:null,error:{code:"RW_CHECKOUT_NOT_RELEASED"}})).toBe("blocked");
  expect(classifyRwCheckoutBoundary(200,{data:{order_id:id}})).toBe("unknown");
  expect(classifyRwCheckoutBoundary(503,null)).toBe("unknown");
  expect(classifyRwCheckoutBoundary(503,{data:null,error:{code:"RW_BOUNDARY_UNAVAILABLE"}})).toBe("unknown");
 });
});
