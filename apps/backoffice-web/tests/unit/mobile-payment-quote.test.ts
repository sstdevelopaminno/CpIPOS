import {describe,expect,it} from "vitest";
import {bindMobilePaymentQuote,mobileCashDraftFromQuote} from "../../src/lib/retail-wholesale/mobile-payment-quote";
import {quoteMobileRwCart} from "../../src/lib/retail-wholesale/mobile-legacy-quote";
import {parseLiveRwTax} from "../../src/lib/retail-wholesale/live-checkout";
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const revision="2026-12-16T09:55:23.000Z",shift=id(3);
const row={id:id(1),sku:"000123",name:"Synthetic",price:930,metadata:{rw_wholesale_price:920},updated_at:revision};
const tax=parseLiveRwTax({id:id(2),updated_at:revision,is_enabled:false,calculation_base:"net_after_discount"});
const input={priceMode:"wholesale",lines:[{productId:id(1),unit:"piece",quantity:2,revision}]};
const quote=()=>quoteMobileRwCart(input,[row],tax);
describe("mobile quote to cash draft",()=>{
 it("uses approved wholesale sell unit and binds exact shift/cart/policy",()=>{
  const q=bindMobilePaymentQuote(quote(),input,shift);
  expect(mobileCashDraftFromQuote(q,input,shift)).toEqual({...input,expectedMinor:184000,policyId:id(2),policyRevision:revision});
  expect(mobileCashDraftFromQuote(q,input,id(4))).toBeNull();
  expect(mobileCashDraftFromQuote(q,{...input,priceMode:"retail"},shift)).toBeNull();
  expect(mobileCashDraftFromQuote(q,{...input,lines:[{...input.lines[0],quantity:1}]},shift)).toBeNull();
  expect(mobileCashDraftFromQuote(q,{...input,lines:[{...input.lines[0],revision:"2026-12-17T09:55:23.000Z"}]},shift)).toBeNull();
 });
 it("does not accept mismatched quote lines, totals, reservation or policy",()=>{
  const q=quote();
  expect(()=>bindMobilePaymentQuote({...q,lines:[{...q.lines[0],quantity:1}]},input,shift)).toThrow();
  expect(()=>bindMobilePaymentQuote({...q,fiscal:{...q.fiscal,grandTotalMinor:1}},input,shift)).toThrow();
  expect(()=>bindMobilePaymentQuote({...q,stockReserved:true},input,shift)).toThrow();
  expect(()=>bindMobilePaymentQuote({...q,policyId:"bad"},input,shift)).toThrow();
 });
 it("read-only noncash VAT quote and missing shift cannot arm checkout",()=>{
  const q=quoteMobileRwCart(input,[row],{...tax,vat:{mode:"exclusive",rateBps:700}});
  expect(mobileCashDraftFromQuote(bindMobilePaymentQuote(q,input,shift),input,shift)).toBeNull();
  expect(mobileCashDraftFromQuote(bindMobilePaymentQuote(quote(),input,null),input,shift)).toBeNull();
 });
});
