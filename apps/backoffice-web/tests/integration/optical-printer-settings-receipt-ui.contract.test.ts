import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
const src=(path:string)=>readFileSync(resolve(process.cwd(),path),"utf8");
describe("Optical work order UI uses existing printer settings",()=>{
 it("keeps PIN outside main view and opens a date-specific popup",()=>{
  const dialog=src("src/components/pos/pos-optical-work-order-detail-dialog.tsx");
  expect(dialog).toContain("ใส่วันนัดรับ");
  expect(dialog).toContain('aria-label={action==="date"?txt("ใส่วันนัดรับ"):txt("ยกเลิกใบงาน")}');
  expect(dialog).toContain('type="date"');
  expect(dialog).toContain('type="password"');
  expect(dialog).toContain('manager_pin:managerPin');
  expect(dialog).toContain('rounded-xl border border-slate-200');
  expect(dialog).not.toContain("ขนาดใบสั่งงาน/ใบเสร็จ");
  expect(dialog).not.toContain('option value={58}');
  expect(dialog).not.toContain('option value={80}');
 });
 it("selects an enabled receipt printer from the existing branch registry and queues its print job",()=>{
  const handler=src("src/app/api/pos/optical/work-orders/[workOrderId]/print/route.ts");
  expect(handler).toContain('resolvePrinterRoutes({auth,purpose:"work_order",fallbackPurposes:["receipt"],legacyRole:"receipt",runtimeDeviceCode})');
  expect(handler).toContain("route.printer.paper_width_mm");
  expect(handler).toContain("routing_printer_device_id");
  expect(handler).toContain("payload_html:html");
  expect(handler).toContain('printerRole:"receipt"');
  expect(handler).toContain("enqueuePrintJob");
  expect(handler).toContain('orderId:null');
  expect(handler).toContain('loadReceipt(new Request(url.toString())');
  expect(handler).not.toContain("printReceiptAutomatically");
  const cashier=src("src/components/pos/pos-sales-module.tsx");
  const pickup=src("src/components/pos/pos-optical-pickup-balance-dialog.tsx");
  expect(cashier).toContain("requestOpticalWorkOrderPrint(workOrderId)");
  expect(pickup).toContain("requestOpticalWorkOrderPrint(orderId,paymentId)");
  expect(pickup).not.toContain("setReceiptWidth");

 });
 it("prints employee display name from saved identity rather than payment received_by UUID",()=>{
  const route=src("src/app/api/pos/optical/work-orders/[workOrderId]/deposit-receipt/route.ts");
  expect(route).toContain('from("users_profiles")');
  expect(route).toContain('select("full_name")');
  expect(route).toContain('cashierName,');
  expect(route).not.toContain('cashierName:payment.received_by');
  const html=src("src/lib/optical/optical-deposit-receipt-80mm.ts");
  expect(html).toContain('input.cashierName');
  expect(html).toContain('class="qr"');
 });

 it("accepts real UUIDs and queues a single original against a confirmed ledger payment",()=>{
  const handler=src("src/app/api/pos/optical/work-orders/[workOrderId]/print/route.ts");
  const expression=handler.split("\n").find(line=>line.startsWith("const uuid="))!.slice("const uuid=".length,-1);
  const validator=new RegExp(expression.slice(1,-2),"i");
  expect(validator.test("1e4823a4-0000-4000-8000-000000000001")).toBe(true);
  expect(validator.test("1e4823a4-0000-4000-8000-0000-000000000001")).toBe(false);
  expect(handler).toContain('runtimeDeviceCode:scope.session.device_code');
  expect(handler).toContain('.eq("tenant_id",auth.tenantId!).eq("branch_id",auth.branchId!).eq("work_order_id",workOrderId)');
  expect(handler).toContain('const paymentId=String(payment.id).toLowerCase()');
  expect(handler).toContain('idempotencyKey:reprint?`optical:copy:${paymentId}:${requestId.toLowerCase()}`:`optical:original:${paymentId}:${copy}`');
  expect(handler).toContain('["pending","printing","printed"].includes(status)');
  expect(handler).toContain("optical_legacy_print_review_required");
  expect(handler).toContain('if(routes.length!==1)');
  expect(handler).toContain('route.printer.paper_width_mm===58?"58":"80"');
  expect(handler).toContain('if(!enqueueAttempted)response.headers.set("X-Optical-Print-State","not-enqueued")');
  const route=src("src/app/api/pos/optical/work-orders/[workOrderId]/deposit-receipt/route.ts");
  expect(route).toContain('paymentQuery=paymentQuery.eq("id",requestedPayment)');
  expect(route).toContain("paidAmount:cumulative");
  expect(route).toContain("receivedThisPayment:received");
  const client=src("src/lib/printing/optical-work-order-print-client.ts");
  expect(client).toContain("wakeNativePrintAgent()");
  expect(client).toContain('window.dispatchEvent(new Event("cpi-windows-print-agent-wake"))');
  expect(src("src/components/pos/pos-optical-work-order-detail-dialog.tsx")).toContain("requestOpticalWorkOrderPrint(id,latestPaymentId)");
 });
});
