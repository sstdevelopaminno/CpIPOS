import {describe,expect,it} from "vitest";
import {verifyOpticalRecoveryReceiptTotals} from "../../src/lib/optical-recovery-receipt-totals";
const order={subtotal:120,total_amount:100,grand_total:100,discount_amount:20,gp_amount:0,tax_total:0,paid_total:100,cash_received:150,change_amount:50};
const lines=[{name:"Frame",quantity:2,unit_price:60,line_total:120}];
describe("Optical committed recovery receipt totals",()=>{
 it("accepts the persisted exact cash and discount snapshot",()=>expect(verifyOpticalRecoveryReceiptTotals(order,lines,100,150)).toBe(true));
 it("refuses stale or incomplete tender",()=>{
  expect(verifyOpticalRecoveryReceiptTotals({...order,change_amount:49},lines,100,150)).toBe(false);
  expect(verifyOpticalRecoveryReceiptTotals({...order,paid_total:99.99},lines,100,150)).toBe(false);
  expect(verifyOpticalRecoveryReceiptTotals({...order,cash_received:null},lines,100,150)).toBe(false);
 });
 it("refuses taxes and GP unsupported by existing receipt renderer",()=>{
  expect(verifyOpticalRecoveryReceiptTotals({...order,tax_total:1},lines,100,150)).toBe(false);
  expect(verifyOpticalRecoveryReceiptTotals({...order,gp_amount:1},lines,100,150)).toBe(false);
 });
 it("refuses wrong or missing original lines",()=>{
  expect(verifyOpticalRecoveryReceiptTotals(order,[],100,150)).toBe(false);
  expect(verifyOpticalRecoveryReceiptTotals(order,[{...lines[0],line_total:119}],100,150)).toBe(false);
 });
});
