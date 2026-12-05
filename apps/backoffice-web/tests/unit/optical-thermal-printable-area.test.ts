import {describe,expect,it} from "vitest";
import QRCode from "qrcode";
import {buildOpticalPickupBarcode,parseOpticalBillRecallCode} from "../../src/lib/optical/optical-deposit-contract";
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
  expect(html).toContain('class="qr"');
 });
 it("preserves QR payload and financial document content between widths",()=>{
  const wide=renderOpticalDepositReceipt80mm({...input,receiptWidthMm:80});
  const narrow=renderOpticalDepositReceipt80mm({...input,receiptWidthMm:58});
  const qr=(html:string)=>html.match(/data:image\/svg\+xml;base64,([^"]+)/)?.[1];
  expect(qr(wide)).toBeTruthy();
  expect(qr(wide)).toBe(qr(narrow));
  expect(wide.slice(wide.indexOf("</style>"))).toBe(narrow.slice(narrow.indexOf("</style>")));
 });

 it.each([[80,36],[58,32]] as const)("preserves exact QR matrix, quiet zone and thermal size on %s mm roll",(paper,qrMm)=>{
  const html=renderOpticalDepositReceipt80mm({...input,receiptWidthMm:paper});
  const data=html.match(/data:image\\/svg\\+xml;base64,([^"]+)/)?.[1];
  expect(data).toBeTruthy();
  const svg=Buffer.from(data!,"base64").toString("utf8");
  const code=buildOpticalPickupBarcode(input.bill.orderId)!;
  const {modules}=QRCode.create(code,{errorCorrectionLevel:"M"});
  const size=modules.size+8;
  expect(svg).toContain(`viewBox="0 0 ${size} ${size}"`);
  expect(svg).toContain('shape-rendering="crispEdges"');
  const actual=new Set(Array.from(svg.matchAll(/M(\\d+) (\\d+)h1v1h-1z/g),m=>`${m[1]},${m[2]}`));
  const expected=new Set<string>();
  for(let y=0;y<modules.size;y++)for(let x=0;x<modules.size;x++)if(modules.get(y,x))expected.add(`${x+4},${y+4}`);
  expect(actual).toEqual(expected);
  expect(Math.floor(qrMm*203/25.4/size)).toBeGreaterThanOrEqual(4);
  expect(html).toContain(`width: ${qrMm}mm; max-width: 100%; height: auto`);
  expect(html).toContain(code);
  expect(parseOpticalBillRecallCode(code)).toBe(input.bill.orderId);
  expect(html).not.toContain('class="barcode"');
 });
});
