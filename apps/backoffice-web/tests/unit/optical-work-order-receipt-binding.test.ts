import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {renderOpticalDepositReceipt80mm} from "../../src/lib/optical/optical-deposit-receipt-80mm";
const base={bill:{tenantId:"tenant",branchId:"branch",orderId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",currencyCode:"LAK" as const,totalAmount:50000,paidAmount:35000,status:"partially_paid" as const},receiptNumber:"000001",storeName:"Optical test",branchName:"Test",createdAtIso:"2026-12-02T04:00:00Z",cashierName:"Test cashier",language:"en" as const,paymentMethod:"cash" as const,items:[{description:"Frame",quantity:1,lineTotal:50000}]};
describe("Optical thermal receipt transaction binding",()=>{
 it("renders actual tender separately from cumulative deposit and balance on configured paper",()=>{
  for(const width of [58,80] as const){
   const html=renderOpticalDepositReceipt80mm({...base,receiptWidthMm:width,receivedThisPayment:10000});
   expect(html).toContain("@page { size: "+width+"mm auto");
   expect(html).toContain("Received this payment");
   expect(html).toContain("Total received");
   expect(html).toContain("Balance due");
   expect(html).toMatch(/10,000/);
   expect(html).toMatch(/35,000/);
   expect(html).toMatch(/15,000/);
   expect(html).toContain("data:image/svg+xml;base64,");
  }
 });
 it("refuses tender greater than cumulative received",()=>expect(()=>renderOpticalDepositReceipt80mm({...base,receivedThisPayment:35001})).toThrow("optical_receipt_invalid_payment_amount"));
 it("pins one scoped ledger entry for every route and copy",()=>{
  const s=readFileSync(new URL("../../src/app/api/pos/optical/work-orders/[workOrderId]/print/route.ts",import.meta.url),"utf8");
  expect(s).toContain("runtimeDeviceCode:scope.session.device_code");
  expect(s).toContain('legacyRole:"receipt",runtimeDeviceCode');
  expect(s).toContain('.eq("work_order_id",workOrderId)');
  expect(s).toContain('encodeURIComponent(payment.id)');
  expect(s).toContain('optical_payment_id:payment.id');
 });
});
