import {describe,expect,it} from "vitest";
import {renderOpticalDepositReceipt80mm,type OpticalDepositReceipt80mmInput} from "../../src/lib/optical/optical-deposit-receipt-80mm";
const input:OpticalDepositReceipt80mmInput={
 bill:{tenantId:"tenant",branchId:"branch",orderId:"1e4823a4-0000-4000-8000-000000000001",currencyCode:"LAK",totalAmount:9876543210,paidAmount:1234567890,status:"partially_paid"},
 receiptNumber:"000002",documentBillNumber:"000002",documentReceiptNumber:"000002",storeName:"IMDC OPTICAL",branchName:"Test branch",createdAtIso:"2026-12-03T04:18:00Z",cashierName:"Cashier",receivedThisPayment:1234567890,paymentMethod:"cash",pickupDateIso:"2026-12-04",
 items:[{description:"กรอบแว่น"+ "LONGSKU".repeat(20),quantity:1,lineTotal:9876543210}]
};
describe("Optical receipt printable area",()=>{
 it.each([[80,68],[58,50]] as const)("limits %s mm roll to %s mm document box", (paper,printable)=>{
  const html=renderOpticalDepositReceipt80mm({...input,receiptWidthMm:paper});
  expect(html).toContain("html,body { width: 100%; max-width: "+printable+"mm;");
  expect(html).toContain(".receipt { width: 100%; max-width: "+printable+"mm; margin: 0; padding: 2mm 1mm;");
  expect(html).toContain("box-sizing: border-box");
  expect(html).toContain("@page { size: "+paper+"mm auto;");
  expect(html).toContain("table-layout: fixed");
  expect(html).toContain("minmax(0, 46%)");
  expect(html).toContain("overflow-wrap: anywhere");
  expect(html).toContain("max-width: 100%; height: auto");
  expect(html).toContain("LONGSKU".repeat(20));
  expect(html).toContain("000002");
  expect(html).toContain("2026-12-04");
  expect(html).toContain('class="barcode"');
 });
 it("preserves barcode payload and financial document content between widths",()=>{
  const wide=renderOpticalDepositReceipt80mm({...input,receiptWidthMm:80});
  const narrow=renderOpticalDepositReceipt80mm({...input,receiptWidthMm:58});
  const barcode=(html:string)=>html.match(/data:image\/svg\+xml;base64,([^"]+)/)?.[1];
  expect(barcode(wide)).toBeTruthy();
  expect(barcode(wide)).toBe(barcode(narrow));
  expect(wide.slice(wide.indexOf("</style>"))).toBe(narrow.slice(narrow.indexOf("</style>")));
 });

 it.each([[80,66],[58,48]] as const)("retains alternating barcode runs at 203dpi on %s mm roll", (paper,innerMm)=>{
  const html=renderOpticalDepositReceipt80mm({...input,receiptWidthMm:paper});
  const data=html.match(/data:image\/svg\+xml;base64,([^"]+)/)?.[1];
  expect(data).toBeTruthy();
  const svg=Buffer.from(data!,"base64").toString("utf8");
  expect(svg).toContain('shape-rendering="crispEdges"');
  const modules=Number(svg.match(/viewBox="0 0 (\d+) 65"/)?.[1]);
  const dots=Math.floor(innerMm*203/25.4);
  expect(dots).toBeGreaterThanOrEqual(modules);
  const bars=Array.from(svg.matchAll(/<rect x="(\d+)" y="0" width="(\d+)" height="65"\/>/g),m=>({x:Number(m[1]),w:Number(m[2])}));
  expect(bars.length).toBeGreaterThan(0);
  // Ideal raster sampling: every black bar and every white gap must survive
  // pixel rounding for different horizontal dot phases. Physical scan is UAT.
  for(const phase of [0,0.25,0.5,0.75]){
    const pixel=(x:number)=>Math.floor(x*dots/modules+phase);
    let end=0;
    for(const bar of bars){
      expect(pixel(bar.x)-pixel(end)).toBeGreaterThanOrEqual(1);
      expect(pixel(bar.x+bar.w)-pixel(bar.x)).toBeGreaterThanOrEqual(1);
      end=bar.x+bar.w;
    }
    expect(pixel(modules)-pixel(end)).toBeGreaterThanOrEqual(10);
  }
 });
});
