import {describe,it,expect} from "vitest";
import {quoteRwFiscal} from "../../src/lib/retail-wholesale/fiscal-quote";
import {mapCatalogRule,quoteCart} from "../../src/lib/retail-wholesale/sales-preview";
const exclusive={mode:"exclusive",rateBps:700} as const;
const inclusive={mode:"inclusive",rateBps:700} as const;
const disabled={mode:"disabled",rateBps:0} as const;
describe("RW fiscal quote candidate",()=>{
 it("adds exclusive VAT after both discounts",()=>{
  const q=quoteRwFiscal({lines:[{id:"A",grossMinor:100000,discount:{kind:"amount",minor:10000}}],billDiscount:{kind:"percent",bps:1000},vat:exclusive});
  expect(q).toMatchObject({subtotalMinor:100000,discountMinor:19000,taxableBaseMinor:81000,vatMinor:5670,grandTotalMinor:86670});
 });
 it("extracts inclusive VAT without adding it again",()=>{
  const q=quoteRwFiscal({lines:[{id:"A",grossMinor:107000}],billDiscount:{kind:"amount",minor:10700},vat:inclusive});
  expect(q).toMatchObject({discountedMinor:96300,taxableBaseMinor:90000,vatMinor:6300,grandTotalMinor:96300});
 });
 it("keeps disabled VAT zero and supports full discount only as a non-payable quote",()=>{
  expect(quoteRwFiscal({lines:[{id:"A",grossMinor:100}],vat:disabled})).toMatchObject({vatMinor:0,taxableBaseMinor:0,grandTotalMinor:100});
  expect(quoteRwFiscal({lines:[{id:"A",grossMinor:100}],billDiscount:{kind:"percent",bps:10000},vat:exclusive})).toMatchObject({grandTotalMinor:0,checkoutEligible:false});
 });
 it("allocates bill discount and tax to cents deterministically independent of order",()=>{
  const lines=[{id:"C",grossMinor:101},{id:"A",grossMinor:101},{id:"B",grossMinor:101}];
  const input={lines,billDiscount:{kind:"amount",minor:1} as const,vat:exclusive};
  const q=quoteRwFiscal(input), reverse=quoteRwFiscal({...input,lines:[...lines].reverse()});
  expect(q).toMatchObject({discountMinor:1,taxableBaseMinor:302,vatMinor:21,grandTotalMinor:323});
  expect(q.lines.find(l=>l.id==="A")?.billDiscountMinor).toBe(1);
  expect(q.lines).toEqual(reverse.lines.reverse());
  expect(q.lines.reduce((s,l)=>s+l.grandTotalMinor,0)).toBe(q.grandTotalMinor);
  expect(q.lines.reduce((s,l)=>s+l.vatMinor,0)).toBe(q.vatMinor);
 });
 it("rounds half up exactly, including fractional satang",()=>{
  expect(quoteRwFiscal({lines:[{id:"A",grossMinor:50}],vat:exclusive}).vatMinor).toBe(4);
  expect(quoteRwFiscal({lines:[{id:"A",grossMinor:50}],billDiscount:{kind:"percent",bps:100},vat:disabled}).discountMinor).toBe(1);
 });
 it("uses the existing RW wholesale base-unit price output",()=>{
  const rule=mapCatalogRule({id:"A",sku:"A",name:"A",price:5,metadata:{rw_wholesale_price:4,rw_wholesale_min_pieces:6,rw_carton_pieces:6}})!;
  const cart=quoteCart([rule],[{productId:"A",unit:"carton",quantity:1}],"wholesale");
  expect(quoteRwFiscal({lines:cart.lines.map(l=>({id:l.productId,grossMinor:l.lineTotalSatang})),vat:exclusive})).toMatchObject({subtotalMinor:2400,vatMinor:168,grandTotalMinor:2568});
 });
 it("rejects invalid rate, negative/fractional totals, duplicate lines, oversized discounts and overflow",()=>{
  const lines=[{id:"A",grossMinor:100}];
  expect(()=>quoteRwFiscal({lines,vat:{mode:"exclusive",rateBps:0}})).toThrow();
  expect(()=>quoteRwFiscal({lines,vat:{mode:"exclusive",rateBps:10001}})).toThrow();
  expect(()=>quoteRwFiscal({lines:[{id:"A",grossMinor:1.5}],vat:disabled})).toThrow();
  expect(()=>quoteRwFiscal({lines:[{id:"A",grossMinor:-1}],vat:disabled})).toThrow();
  expect(()=>quoteRwFiscal({lines:[...lines,...lines],vat:disabled})).toThrow();
  expect(()=>quoteRwFiscal({lines,billDiscount:{kind:"amount",minor:101},vat:disabled})).toThrow();
  expect(()=>quoteRwFiscal({lines:[{id:"A",grossMinor:999999999999}],vat:exclusive})).toThrow();
 });
});
