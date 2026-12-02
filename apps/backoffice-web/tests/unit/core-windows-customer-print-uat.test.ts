import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {applyWindowsThermalDocumentGeometry,coreWindowsThermalLayout} from "@/lib/printing/windows-thermal-profile";
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("CORE Windows customer print UAT regression",()=>{
 it("keeps per-device measured safe area for all thermal main roots without changing kitchen data",()=>{
  const layout=coreWindowsThermalLayout(80,62,-3.5);
  expect(layout).toEqual({width:62,left:5.5});
  const html='<html><head><style>main{width:80mm}</style></head><body><main class="ticket">โต๊ะ 01 รอบ 2</main></body></html>';
  const result=applyWindowsThermalDocumentGeometry(html,80,layout,"shift");
  expect(result).toContain("max-width:62mm!important;margin:0 0 0 5.5mm!important");
  expect(result).toContain('<main class="ticket">โต๊ะ 01 รอบ 2</main>');
  expect(read("lib/printing/routed-print-service.ts")).toContain('html=applyWindowsThermalDocumentGeometry(html,paperWidth,layout,"shift")');
 });
 it("separates the CORE drawer enqueue after successful payment from receipt preparation; preserves other packages",()=>{
  const payment=read("app/api/pos/payments/route.ts");
  expect(payment.indexOf("if (!txResult.ok)")).toBeLessThan(payment.indexOf("const committedPrintTask"));
  expect(payment).toContain("if(preparedReceipt.context?.windowsCore && !preparedReceipt.context.rwThermal)");
  expect(payment).toContain("await Promise.all([receiptTask,queueDrawer()])");
  expect(payment).toContain("await receiptTask;\n            await queueDrawer();");
 });
 it("excludes zero quantity zero amount only from CORE receipt output, retains source and custom rows",()=>{
  const route=read("lib/printing/routed-print-service.ts");
  expect(route).toContain("windowsCore&&!rwThermal?args.items.filter(item=>!(Number(item.quantity)===0&&Number(item.line_total)===0)):args.items");
  expect(route).toContain("items: receiptItems,");
  expect(read("components/pos-preview/pos-receipts-workspace.tsx")).toContain("args.windowsThermalProfile?.coreWindows!==true||Number(item.quantity)!==0||Number(item.line_total)!==0");
 });
 it("uses bounded authenticated CORE foreground burst, never parallel claims or replay",()=>{
  const agent=read("components/printing/windows-native-print-agent.tsx");
  expect(agent).toContain('urgent&&authenticatedClaimReady&&authenticatedCoreWarmRenderer&&document.visibilityState==="visible"');
  expect(agent).toContain("Math.max(immediateBurstUntil,Date.now()+5_000)");
  expect(agent).toContain("if (stopped || inFlight) return;");
  expect(agent).toContain("if (spoolAccepted) throw error;");
 });
});
