import { describe, expect, it } from "vitest";
import {readFileSync} from "node:fs";
import {applyWindowsThermalDocumentGeometry,coreWindowsThermalLayout,calibratedWindowsThermalLayout,calibrateSalesReportHtml,profileLayout,type WindowsThermalProfile} from "@/lib/printing/windows-thermal-profile";

const p:WindowsThermalProfile={printerName:"XP-80",paper:80,...profileLayout(80,62,-6),prewarm:true};
describe("receipt history and report thermal safe area",()=>{
 it("uses the exact device calibration and preserves physical paper width",()=>{
   expect(calibratedWindowsThermalLayout(80,p,"xp-80")).toEqual({width:62,left:3});
   const body='<html><head><style>@page{size:80mm auto;margin:0}</style></head><body><main class="receipt">฿123,456.78</main></body></html>';
   const html=calibrateSalesReportHtml(body,80,p,"XP-80");
   expect(html).toContain("width:62mm;margin:0 0 0 3mm");
   expect(html).toContain("padding:2mm 1mm 3mm");
   expect(html).toContain("word-break:break-word");
   expect(html).toContain("@page{size:80mm auto;margin:0}");
   expect(html).toContain('<main class="receipt">฿123,456.78</main>');
   expect(calibrateSalesReportHtml(body,80,p,"Other printer")).toBe(body);
   expect(calibrateSalesReportHtml(body,58,p,"XP-80")).toBe(body);
 });
 it("never applies foreign, unknown or overflowing printer calibration",()=>{
   expect(calibratedWindowsThermalLayout(80,p,null)).toBeNull();
   expect(calibratedWindowsThermalLayout(58,p,"XP-80")).toBeNull();
   expect(calibratedWindowsThermalLayout(80,{...p,width:70,left:15},"XP-80")).toBeNull();
   expect(profileLayout(80,undefined,undefined)).toEqual({width:56,left:1});
   expect(profileLayout(80,999,99)).toEqual({width:56,left:1});
   expect(profileLayout(58,62,-6)).toEqual({width:45,left:1});
 });
 it("prepares renderer ahead of print, retains single confirmation and PIN approval",()=>{
   const read=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
   const scope=read("lib/printing/windows-thermal-profile-service.ts");
   for(const condition of ['.eq("tenant_id",session.tenant_id)', '.eq("branch_id",session.branch_id)', '.eq("enabled",true)', '.eq("metadata->>target_runtime","windows_native")', '.eq("metadata->>windows_device_code",session.device_code)', "candidates.length!==1"])expect(scope).toContain(condition);
   const receipts=read("components/pos-preview/pos-receipts-workspace.tsx");
   expect(receipts).toContain('@page { size: ${paperWidthMm}mm auto; margin: 0; }');
   expect(receipts).not.toContain("Math.max(90, pageHeightMm - 4)");
   expect(receipts).toContain("calibratedWindowsThermalLayout(paperWidthMm,args.windowsThermalProfile,selectedWindowsPrinterName())");
   expect(receipts).toContain("manager_pin: reprint.pin");
   expect(receipts.indexOf('body?.data?.mode !== "windows_local_authorized"')).toBeLessThan(receipts.indexOf("await printWindowsReceiptHtml(receiptHtml!"));
   const summary=read("components/pos-preview/sales-summary-print-dialog.tsx");
   expect(summary).toContain("calibrateSalesReportHtml(json.data.html,paper,windowsThermalProfile,selectedWindowsPrinterName())");
   expect(summary).toContain("setPreviewHash(json.data.previewHash)");
   expect(summary).toContain("windowsThermalProfile?.coreWarm===true");
   expect(receipts).toContain("windowsThermalProfile?.coreWarm===true");
   expect(summary).toContain("printWindowsReceiptHtml(html,{reprint:true,verifiedCoreWarm:");
   expect(summary).toContain("if(!html||!previewHash||preparedSignature!==signature||busy||attempted)return;");
   const bridge=read("lib/printing/windows-local-printer-test.ts");
   expect(bridge).toContain("if(warmedRuntimeToken===token)return;");
   expect(bridge).toContain("return warming.promise;");
   expect(bridge).toContain("generation === warmupGeneration");
 });
});

describe("core Windows printable width P0",()=>{
 it("uses centered conservative defaults, retains measured widths and clamps offsets",()=>{
  expect(coreWindowsThermalLayout(80)).toEqual({width:68,left:6});
  expect(coreWindowsThermalLayout(58)).toEqual({width:48,left:5});
  expect(coreWindowsThermalLayout(80,72,0)).toEqual({width:72,left:4});
  expect(coreWindowsThermalLayout(80,62,-6)).toEqual({width:62,left:3});
  expect(coreWindowsThermalLayout(80,999,999)).toEqual({width:68,left:12});
 });
 it("accepts wider measured profiles only for the authenticated core printer",()=>{
  const p:WindowsThermalProfile={printerName:"XP-80",paper:80,width:72,left:4,prewarm:false,coreWindows:true};
  expect(calibratedWindowsThermalLayout(80,p,"XP-80")).toEqual({width:72,left:4});
  expect(calibratedWindowsThermalLayout(80,{...p,coreWindows:false},"XP-80")).toBeNull();
  expect(calibratedWindowsThermalLayout(80,p,"other")).toBeNull();
 });
});

describe("final manual thermal geometry",()=>{
  it.each([["receipt",80,62,5.5],["report",80,62,5.5],["shift",58,45,6.5]] as const)("applies %s exact device geometry without changing the body", (kind,paper,width,left)=>{
    const source='<html><head><style>@page{size:auto;margin:2mm}main{max-width:56mm}</style></head><body><main class="receipt58">฿199.00</main></body></html>';
    const html=applyWindowsThermalDocumentGeometry(source,paper,{width,left},kind);
    expect(html).toContain('@page{size:'+paper+'mm auto;margin:0}');
    expect(html).toContain('max-width:'+width+'mm!important;margin:0 0 0 '+left+'mm!important');
    expect(html).toContain('<main class="receipt58">฿199.00</main>');
    expect(applyWindowsThermalDocumentGeometry(html,paper,{width,left},kind)).toBe(html);
    expect(applyWindowsThermalDocumentGeometry(source,paper,{width:80,left:9},kind)).toBe(source);
  });
});
