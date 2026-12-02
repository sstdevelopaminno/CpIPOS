import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderPaymentNoticeHtml, type PaymentNoticeHtmlInput } from "../../src/lib/printing/payment-notice-html-template";
const input: PaymentNoticeHtmlInput = {
  paperWidthMm:80,storeName:"RW Store",branchName:"Main",sellerName:"Cashier",
  orderNo:"RW-123",createdAtIso:"2026-12-02T00:00:00Z",
  items:[{name:"สินค้า ABC very-long-label",quantity:2,unitPrice:50,lineTotal:100}],
  discountAmount:0,taxAmount:0,totalAmount:100,qrDataUri:"data:image/png;base64,AA=="
};
describe("RW Windows payment notice geometry",()=>{
  it("centers 80 and 58 mm without changing the paper size or document status",()=>{
    for(const [paper,width,left] of [[80,68,6],[58,45,6.5]] as const){
      const html=renderPaymentNoticeHtml({...input,paperWidthMm:paper,rwThermal:{}});
      expect(html).toContain(`@page { size: ${paper}mm auto; margin: 0; }`);
      expect(html).toContain(`--notice-printable-width-mm: ${width}; width: ${width}mm; margin: 0 0 0 ${left}mm;`);
      expect(html).toContain("table-layout:fixed");
      expect(html).toContain("width:min(");
      expect(html).toContain("ยังไม่ใช่ใบเสร็จรับเงิน");
      expect(html).toContain("100.00");
    }
  });
  it("honors bounded device calibration and preserves standard notices when not RW",()=>{
    expect(renderPaymentNoticeHtml({...input,rwThermal:{thermalPrintableWidthMm:64,thermalOffsetMm:2}}))
      .toContain("--notice-printable-width-mm: 64; width: 64mm; margin: 0 0 0 10mm;");
    const legacy=renderPaymentNoticeHtml(input);
    expect(legacy).toContain("--notice-printable-width-mm: 56; width: 56mm; margin: 0 0 0 1mm;");
    expect(legacy).not.toContain(".notice{box-sizing:border-box;padding-inline:1mm;");
    expect(renderPaymentNoticeHtml({...input,paperWidthMm:58})).toContain("--notice-printable-width-mm: 45; width: 45mm; margin: 0 0 0 1mm;");
  });
  it("routes the optional RW layout only through server-authorized matching Windows printer",()=>{
    const source=readFileSync(new URL("../../src/lib/printing/routed-print-service.ts",import.meta.url),"utf8");
    const fn=source.slice(source.indexOf("export async function queueRoutedPaymentNotice("),source.indexOf("export async function queueRoutedKitchenTicketPrint("));
    for(const part of ['args.runtimeDeviceCode===args.session.device_code','target_runtime==="windows_native"','windows_device_code===args.session.device_code','const rwNotice=!windowsCore','getCustomPosStockUiMode(args.auth.tenantId!).catch(()=>"legacy")==="retail_wholesale"','rwNotice&&isBoundRwNoticeRoute(route)?{rwThermal:rwRouteCalibration(route,args.runtimeDeviceCode)}','document_type: "payment_notice"','payment_status: "pending"'])expect(fn).toContain(part);
  });
});
