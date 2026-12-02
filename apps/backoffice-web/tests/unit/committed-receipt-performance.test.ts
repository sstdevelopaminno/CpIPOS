import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
const read=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
describe("shared committed receipt performance",()=>{
 it("starts print work after successful payment and overlaps read-only preparation",()=>{
  const s=read("app/api/pos/payments/route.ts");
  expect(s.indexOf("if (!txResult.ok)")).toBeLessThan(s.indexOf("const committedPrintTask"));
  expect(s).toContain("const deferredPrintPreflight = Promise.all([");
  expect(s).toContain("prepareRoutedSalesReceiptContext({auth,runtimeDeviceCode:scope.session.device_code");
  expect(s).toContain("preparedContext: preparedReceipt.context");
  expect(s.indexOf("await receiptTask;")).toBeLessThan(s.indexOf("await queueDrawer();"));
  expect(s).toContain("after(async () => { await committedPrintTask; });");
  const routed=read("lib/printing/routed-print-service.ts");
  expect(routed).toContain("args.preparedContext ?? await prepareRoutedSalesReceiptContext(args)");
  expect(routed).toContain('idempotencyKey: `sales-receipt:${args.order.id}`');
 });
 it("keeps foreground queue bursts bounded and idle polling opt-in",()=>{
  const s=read("components/printing/windows-native-print-agent.tsx");
  expect(s).toContain("authenticatedClaimReady = true");
  expect(s).toContain('authenticatedClaimReady && document.visibilityState === "visible" && Date.now() < immediateBurstUntil');
  expect(s).toContain("immediateBurstUntil = Math.max(immediateBurstUntil,Date.now() + 3_000)");
  expect(s).toContain("Math.max(immediateBurstUntil,Date.now()+5_000)");
  expect(s).toContain('authenticatedClaimReady && enrolledFastPrinter && document.visibilityState==="visible"');
  expect(s).toContain("nextMs = Math.min(nextMs, 250)");
  expect(s).toContain("if (stopped || inFlight) return;");
  expect(s).toContain("authenticatedClaimReady = false;");
  expect(s).toContain("nextMs = 15_000");
  expect(s).toContain("if (spoolAccepted) throw error;");
 });
 it("starts native receipt before final UI reads and wakes confirmed provider and recycling flows",()=>{
  const n=read("app/api/pos/orders/[orderId]/pay/route.ts");
  expect(n).toContain("if(paymentResult?.duplicate_request!==true)");
  expect(n.indexOf("const committedPrintTask")).toBeLessThan(n.indexOf("const [{items},{payments},storeProfile]=await Promise.all"));
  const r=read("lib/printing/recycling-receipt-print-service.ts");
  expect(r).toContain("const [tx, lines, tenant, branch, languageCode, store, taxSettings, routes] = await Promise.all([");
  const ui=read("components/pos/recycling-pos-workspace.tsx");
  expect(ui).toContain("hasLocalWindowsPrintBridge() || jobs.some(job=>job.fast_wake===true)");
  expect(ui).toContain("wakeNativePrintAgent()");
  expect(read("components/pos/pos-sales-module.tsx")).toContain('if (body.data.status === "paid") {\n          wakeNativePrintAgent();');
 });
});
