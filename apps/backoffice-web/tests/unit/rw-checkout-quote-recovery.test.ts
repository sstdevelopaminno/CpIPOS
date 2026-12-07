import {describe,it,expect} from "vitest";
import {quoteRwCheckoutReadOnly,type RwQuotePolicy} from "../../src/lib/retail-wholesale/checkout-quote";
import {beginRwPending,finishRwPending,readRwPending,RW_RECOVERY_KEY} from "../../src/lib/retail-wholesale/checkout-recovery";
const t="00000000-0000-0000-0000-000000000001",b="00000000-0000-0000-0000-000000000011",id="00000000-0000-0000-0000-000000000041",req="00000000-0000-0000-0000-000000000042",p="00000000-0000-0000-0000-000000000043";
const revision="2026-12-03T06:00:00Z";
const body={request_id:req,lines:[{product_id:id,unit:"carton",quantity:1,revision}],expected_minor:2835,price_mode:"wholesale",tender:{cash_minor:2835,transfer_minor:0,cash_received_minor:3000,evidence_id:null},fiscal:{policy_id:p,revision:1,bill_discount:{kind:"percent",bps:1000},line_discounts:{}}};
const rules=[{id,sku:"A",name:"A",retailMinor:625,wholesaleMinor:525,minimum:6,pack:null,carton:6,revision}];
const policy:RwQuotePolicy={id:p,tenantId:t,branchId:b,revision:1,vat:{mode:"inclusive",rateBps:700},maxDiscountBps:2000};
describe("RW read-only quote and browser recovery",()=>{
 it("reprices decimal wholesale from scoped catalog and server policy",()=>{
 const q=quoteRwCheckoutReadOnly(body,{tenantId:t,branchId:b},rules,policy);
 expect(q.fiscal).toMatchObject({subtotalMinor:3150,discountMinor:315,netBeforeTaxMinor:2650,vatMinor:185,grandTotalMinor:2835});
 expect(q).toMatchObject({expectedMatches:true,checkoutEnabled:false,stockReserved:false,synthetic:true});
 expect(quoteRwCheckoutReadOnly({...body,expected_minor:2800,tender:{...body.tender,cash_minor:2800}},{tenantId:t,branchId:b},rules,policy).expectedMatches).toBe(false);
 });
 it("rejects changed revisions, unrelated policy and excess discount",()=>{
 for(const pol of [{...policy,tenantId:b},{...policy,revision:2},{...policy,maxDiscountBps:999}])expect(()=>quoteRwCheckoutReadOnly(body,{tenantId:t,branchId:b},rules,pol)).toThrow();
 expect(()=>quoteRwCheckoutReadOnly(body,{tenantId:t,branchId:b},[{...rules[0],revision:"changed"}],policy)).toThrow();
 });
 it("persists before submit and never clears ambiguous outcomes or another scope",()=>{
 const map=new Map<string,string>();const storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v)},removeItem:(k:string)=>{map.delete(k)}};
 const row=beginRwPending(storage,req,"a".repeat(64));expect(readRwPending(storage)).toEqual(row);
 expect(()=>beginRwPending(storage,p,"b".repeat(64))).toThrow();
 finishRwPending(storage,row,"unknown");expect(readRwPending(storage)).toEqual(row);
 expect(()=>finishRwPending(storage,{...row,scopeKey:"b".repeat(64)},"blocked")).toThrow();
 finishRwPending(storage,row,"blocked");expect(readRwPending(storage)).toBeNull();
 storage.setItem(RW_RECOVERY_KEY,"broken");expect(()=>readRwPending(storage)).toThrow();
 });
});
