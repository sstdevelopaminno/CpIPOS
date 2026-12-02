import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {rwThermalLayout,renderRwShiftSlip} from "@/lib/printing/rw-thermal-layout";
import {renderReceiptHtml} from "@/lib/printing/receipt-html-template";
const sample={paper:80 as const,kind:"close" as const,branchName:"สาขาหลัก <001>",storeName:"ร้านทดสอบ",shiftId:"synthetic-shift",openedAt:"2026-12-01T01:00:00Z",closedAt:"2026-12-01T02:00:00Z",openingCash:500,expectedCash:650,actualCash:645,orderCount:4,cancelledCount:1,salesTotal:250,cashTotal:150,transferTotal:100,cashCounted:true,operator:"เจ้าของ"};
const receipt={paperWidthMm:80 as const,storeName:"ร้านทดสอบ",branchName:"001",sellerName:"owner",orderNo:"SYNTHETIC-1",paidAtIso:"2026-12-01T02:00:00Z",items:[{name:"สาย USB",quantity:1,unitPrice:199,lineTotal:199}],discountAmount:0,totalAmount:199,paymentMethod:"cash",cashReceived:200,changeAmount:1};
const src=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("CUSTOM RW thermal layout and auto-shift contract",()=>{
 it("centers 68mm on 80mm and retains safe 58mm, clamps calibration",()=>{
  expect(rwThermalLayout(80)).toEqual({width:68,left:6});
  expect(rwThermalLayout(58)).toEqual({width:45,left:6.5});
  expect(rwThermalLayout(80,90,999)).toEqual({width:70,left:10});
  expect(rwThermalLayout(80,Number.NaN,Number.NaN)).toEqual({width:68,left:6});
 });
 it("uses a safe calibrated ink area on the 80mm RW receipt and shift slips",()=>{
  expect(rwThermalLayout(80,62,-6)).toEqual({width:62,left:3});
  expect(renderRwShiftSlip({...sample,width:62,offset:-6})).toContain("width:62mm;margin:0 0 0 3mm");
  expect(renderReceiptHtml({...receipt,retailWholesaleThermal:true,thermalPrintableWidthMm:62,thermalOffsetMm:-6})).toContain("width: 62mm; margin: 0 0 0 3mm");
 });
 it("uses scoped Windows calibration for manual shift reports, preserving other devices",()=>{
  const page=src("app/preview/pos/shift/page.tsx"),history=src("components/pos/pos-shift-history-module.tsx");
  expect(page).toContain("await rwThermalPrintEnabled(");
  expect(page).toContain('.eq("metadata->>windows_device_code", session.device_code)');
  expect(page).toContain('rwThermalLayout(80, metadata?.windows_receipt_printable_mm, metadata?.windows_receipt_offset_mm)');
  expect(history).toContain('args.rwWindowsLayout ? (args.rwWindowsLayout.paper??80)+"mm" : "58mm"');
  expect(history).toContain('!viaBluetooth && hasLocalWindowsPrintBridge() ? rwWindowsLayout : null');
  expect(history).toContain('printWindowsReceiptHtml(receiptHtml, { reprint: true,thermalProfile:windowsThermalProfile');
  expect(history).toContain('printInFlightRef.current = true');
 });
 it("prints opening float only on open slip and authoritative reconciled fields on close",()=>{
  const open=renderRwShiftSlip({...sample,kind:"open"});
  expect(open).toContain("ใบเปิดกะ");
  expect(open).toContain("500.00");
  expect(open).not.toContain("ยอดขาย");
  const close=renderRwShiftSlip(sample);
  expect(close).toContain("ใบปิดกะ");
  expect(close).toContain("250.00");
  expect(close).toContain("150.00");
  expect(close).toContain("100.00");
  expect(close).toContain("-5.00");
  expect(close).toContain("width:68mm;margin:0 0 0 6mm");
  expect(close).toContain("&lt;001&gt;");
  expect(renderRwShiftSlip({...sample,cashCounted:false})).toContain("ไม่ได้ตรวจนับ");
 });
 it("changes only explicitly enabled receipt templates",()=>{
  const legacy=renderReceiptHtml(receipt);
  const rw=renderReceiptHtml({...receipt,retailWholesaleThermal:true});
  expect(legacy).toContain("width: 56mm; margin: 0 0 0 1mm");
  expect(rw).toContain("width: 68mm; margin: 0 0 0 6mm");
  expect(rw).toContain("฿199.00");
  expect(rw).toContain("฿1.00");
  const recycling=renderReceiptHtml({...receipt,compactRecycling:true,centerThermalContent:true});
  expect(renderReceiptHtml({...receipt,compactRecycling:true,centerThermalContent:true,retailWholesaleThermal:true})).toBe(recycling);
 });
 it("uses the existing authenticated queue after shift commit, stable first print key and retains legacy flow",()=>{
  const routed=src("lib/printing/routed-print-service.ts");
  const open=src("app/api/pos/shifts/open/route.ts"),close=src("app/api/pos/shifts/close/route.ts"),history=src("components/pos/pos-shift-history-module.tsx");
  expect(routed).toContain('process.env.RW_THERMAL_SHIFT_PRINT_ENABLED!=="true"');
  expect(routed).toContain('from("rw_live_branch_release")');
  expect(routed).toContain('getCustomPosStockUiMode(auth.tenantId,{strictWrite:true})==="retail_wholesale"');
  expect(routed).toContain("auto-first-${args.kind}-v1");
  expect(routed).toContain("autoFirst:true");
  expect(open.indexOf('await bindSessionToShift(createdShift.id)')).toBeLessThan(open.indexOf("await queueRwShiftTransition("));
  expect(close.indexOf("if (closeTotalsUpdate.error)")).toBeLessThan(close.indexOf("await queueRwShiftTransition("));
  expect(close).toContain("closeSummary:{order_count:orderCount");
  expect(history).toContain('else void printCloseReceipt(closeBody.data, "auto_first")');
  expect(history).toContain('closeBody.data.rw_shift_print_status==="queued"');
 });
});
