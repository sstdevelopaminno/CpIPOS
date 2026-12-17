import {describe,it,expect} from "vitest";
import {mobileRwRule,quoteMobileRwCart} from "../../src/lib/retail-wholesale/mobile-legacy-quote";
import {parseLiveRwTax} from "../../src/lib/retail-wholesale/live-checkout";
const id="00000000-0000-4000-8000-000000000001",revision="2026-12-16T09:55:23.000Z";
const row={id,sku:"TEST-001",name:"Synthetic carton",price:930,metadata:{rw_wholesale_price:920},updated_at:revision};
const tax=parseLiveRwTax({id:"00000000-0000-4000-8000-000000000002",updated_at:revision,is_enabled:false,calculation_base:"net_after_discount"});
const request={priceMode:"retail",lines:[{productId:id,unit:"piece",quantity:2,revision}]};
describe("mobile legacy read-only quote",()=>{
 it("prices each stored sell unit without inferring carton conversion",()=>{
  const q=quoteMobileRwCart(request,[row],tax);
  expect(q.lines[0].lineTotalSatang).toBe(186000);
  expect(q.lines[0].baseQuantity).toBe(2);
  expect(q.checkoutEnabled).toBe(false);
  expect(q.stockReserved).toBe(false);
  expect(row.metadata.rw_wholesale_price).toBe(920);
 });
 it("uses approved legacy wholesale price immediately for the stored sell unit",()=>{
  for(const quantity of [1,2]){
   const q=quoteMobileRwCart({...request,priceMode:"wholesale",lines:[{...request.lines[0],quantity}]},[row],tax);
   expect(q.lines[0].lineTotalSatang).toBe(92000*quantity);
   expect(q.lines[0].baseQuantity).toBe(quantity);
   expect(q.readOnly).toBe(true);expect(q.checkoutEnabled).toBe(false);expect(q.stockReserved).toBe(false);
  }
  expect(row.metadata).toEqual({rw_wholesale_price:920});
 });
 it.each([0,-1,931,920.005,NaN,Infinity,"920"])("rejects invalid legacy wholesale price %s",price=>{
  expect(()=>mobileRwRule({...row,metadata:{rw_wholesale_price:price}},"wholesale")).toThrow();
 });
 it("rejects guessed conversions, stale revisions and client-supplied prices in wholesale mode",()=>{
  const wholesale={...request,priceMode:"wholesale"};
  expect(()=>quoteMobileRwCart({...wholesale,lines:[{...request.lines[0],unit:"carton"}]},[row],tax)).toThrow();
  expect(()=>quoteMobileRwCart({...wholesale,lines:[{...request.lines[0],revision:"2026-12-15T09:55:23.000Z"}]},[row],tax)).toThrow();
  expect(()=>quoteMobileRwCart({...wholesale,lines:[{...request.lines[0],unitPrice:1}]},[row],tax)).toThrow();
  expect(()=>mobileRwRule({...row,metadata:{rw_wholesale_price:920,rw_carton_pieces:0}},"wholesale")).toThrow();
 });
 it("allows retail with zero wholesale placeholder",()=>expect(mobileRwRule({...row,metadata:{rw_wholesale_price:0}}).retailMinor).toBe(93000));
 it("rejects zero retail, invalid conversion and stale revision",()=>{
  expect(()=>mobileRwRule({...row,price:0})).toThrow();
  expect(()=>mobileRwRule({...row,metadata:{rw_wholesale_price:920,rw_carton_pieces:0}})).toThrow();
  expect(()=>quoteMobileRwCart({...request,lines:[{...request.lines[0],revision:"2026-12-15T09:55:23.000Z"}]},[row],tax)).toThrow();
 });
 it("keeps canonical wholesale threshold behavior",()=>{
  const q=quoteMobileRwCart({...request,priceMode:"wholesale"},[{...row,metadata:{rw_wholesale_price:920,rw_wholesale_min_pieces:2}}],tax);
  expect(q.lines[0].lineTotalSatang).toBe(184000);
  const below=quoteMobileRwCart({...request,priceMode:"wholesale",lines:[{...request.lines[0],quantity:1}]},[{...row,metadata:{rw_wholesale_price:920,rw_wholesale_min_pieces:2}}],tax);
  expect(below.lines[0].lineTotalSatang).toBe(93000);
 });
});
