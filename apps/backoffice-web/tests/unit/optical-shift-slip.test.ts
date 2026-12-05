import {describe,it,expect} from "vitest";
import {renderOpticalShiftSlip,opticalShiftSlipLayout,type OpticalShiftSlipInput} from "@/lib/printing/optical-shift-slip";
const sample:OpticalShiftSlipInput={paper:80,language:"lo",currency:"LAK",kind:"close",store:"QA <store>",branch:"QA",operator:"QA",shiftId:"synthetic",openedAt:"2026-12-05T00:00:00Z",closedAt:"2026-12-05T03:00:00Z",openingCash:100,expectedCash:300,actualCash:300,workCash:200,workTransfer:100,legacySales:0,legacyCash:0,legacyTransfer:0,cancelled:1};
describe("Optical shift thermal documents",()=>{
 it.each([58,80] as const)("centers %s mm in printable viewport",paper=>{
  const html=renderOpticalShiftSlip({...sample,paper});expect(html).toContain("@page{size:"+paper+"mm auto;margin:0}");expect(html).toContain("max-width:"+(paper===80?68:48)+"mm;margin:0 auto");expect(html).toContain("ຮັບເງິນສົດໃບວຽກ");expect(html).toContain("200 LAK");expect(html).toContain("QA &lt;store&gt;");expect(html).not.toContain("window.print");
 });
 it("keeps opening distinct",()=>{const html=renderOpticalShiftSlip({...sample,kind:"open",language:"th"});expect(html).toContain("ใบเปิดกะ");expect(html).not.toContain("เงินสดนับจริง");expect(opticalShiftSlipLayout(80,999,999)).toEqual({width:68,offset:3});});
 it("provides complete localized native text, not an ID-only placeholder",()=>{const text=renderOpticalShiftSlip({...sample,language:"en"},"text");expect(text).toContain("QA <store>");expect(text).toContain("Opening cash: 100 LAK");expect(text).toContain("Work-order cash receipts: 200 LAK");expect(text).toContain("Counted cash: 300 LAK");expect(text).toContain("Operator: QA");expect(text).not.toContain("<html");});
 it("separates work receipts from sales",()=>{const html=renderOpticalShiftSlip({...sample,language:"en",actualCash:null});expect(html).toContain("Work-order cash receipts");expect(html).toContain("POS sales");expect(html).toContain("Counted cash</th><td>—");});
});
