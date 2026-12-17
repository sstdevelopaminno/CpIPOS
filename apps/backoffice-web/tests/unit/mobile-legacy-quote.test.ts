import {describe,it,expect} from "vitest";
import {mobileRwRule,quoteMobileRwCart} from "../../src/lib/retail-wholesale/mobile-legacy-quote";
import {parseLiveRwTax} from "../../src/lib/retail-wholesale/live-checkout";
const id="81a82358-0e67-4836-91d7-1be3dd6aea85",revision="2026-12-16T09:55:23.000Z";
const row={id,sku:"8850250011057",name:"Synthetic carton",price:930,metadata:{rw_wholesale_price:920},updated_at:revision};
const tax=parseLiveRwTax({id:"ce9be99f-47c9-40d5-813d-fb5b2c4c7050",updated_at:revision,is_enabled:false,calculation_base:"net_after_discount"});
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
 it("rejects missing wholesale threshold rather than guessing",()=>expect(()=>quoteMobileRwCart({...request,priceMode:"wholesale"},[row],tax)).toThrow());
 it("allows retail with zero wholesale placeholder",()=>expect(mobileRwRule({...row,metadata:{rw_wholesale_price:0}}).retailMinor).toBe(93000));
 it("rejects zero retail, invalid conversion and stale revision",()=>{
  expect(()=>mobileRwRule({...row,price:0})).toThrow();
  expect(()=>mobileRwRule({...row,metadata:{rw_wholesale_price:920,rw_carton_pieces:0}})).toThrow();
  expect(()=>quoteMobileRwCart({...request,lines:[{...request.lines[0],revision:"2026-12-15T09:55:23.000Z"}]},[row],tax)).toThrow();
 });
 it("keeps canonical wholesale threshold behavior",()=>{
  const q=quoteMobileRwCart({...request,priceMode:"wholesale"},[{...row,metadata:{rw_wholesale_price:920,rw_wholesale_min_pieces:2}}],tax);
  expect(q.lines[0].lineTotalSatang).toBe(184000);
 });
});
