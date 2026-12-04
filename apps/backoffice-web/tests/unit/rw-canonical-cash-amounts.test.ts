import {describe,it,expect} from "vitest";
import {parseLiveRwTax} from "../../src/lib/retail-wholesale/live-checkout";
import {prepareRwCanonicalCashAmounts} from "../../src/lib/retail-wholesale/canonical-cash-amounts";
const settings={id:"00000000-0000-0000-0000-000000000001",calculation_base:"net_after_discount",updated_at:"2026-12-03T06:00:00Z",is_enabled:true,settings:{lines:[{is_active:true,label:"VAT",mode:"add_to_bill",rate_pct:7}]}};
describe("RW canonical cash VAT preparation",()=>{
 it("adds explicitly configured VAT once and preserves original subtotal",()=>{
  const p=parseLiveRwTax(settings),v=prepareRwCanonicalCashAmounts([{id:"a",grossMinor:3150}],p,3371,3500);
  expect(v).toMatchObject({canonicalSubtotalMinor:3150,canonicalTaxMinor:221,canonicalGrandTotalMinor:3371,changeMinor:129,writeAllowed:false});
 });
 it("allocates rounding at bill level and rejects stale expected amount",()=>{
  const p=parseLiveRwTax(settings),lines=[{id:"b",grossMinor:5},{id:"a",grossMinor:5}];
  expect(prepareRwCanonicalCashAmounts(lines,p,11,11).fiscal.lines.reduce((sum,l)=>sum+l.vatMinor,0)).toBe(1);
  expect(()=>prepareRwCanonicalCashAmounts(lines,p,10,11)).toThrow("RW_LIVE_QUOTE_CONFLICT");
 });
 it("matches additive no-discount canonical SQL fixture",()=>{
  const p=parseLiveRwTax(settings);
  expect(prepareRwCanonicalCashAmounts([{id:"a",grossMinor:3000}],p,3210,3210)).toMatchObject({canonicalSubtotalMinor:3000,canonicalTaxMinor:210,canonicalGrandTotalMinor:3210,paidMinor:3210,changeMinor:0,writeAllowed:false});
 });
 it("preserves disabled policy and rejects unsupported deduct semantics",()=>{
  const p=parseLiveRwTax({...settings,is_enabled:false});
  expect(prepareRwCanonicalCashAmounts([{id:"a",grossMinor:3150}],p,3150,3500)).toMatchObject({canonicalTaxMinor:0,changeMinor:350});
  expect(()=>parseLiveRwTax({...settings,settings:{lines:[{...settings.settings.lines[0],mode:"deduct_from_bill"}]}})).toThrow();
 });
});
