import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("sale-only Windows print latency",()=>{
 it("avoids competing browser receipt preparation for native RW, preserves existing core and browser guards",()=>{
  const sale=read("components/pos/pos-sales-module.tsx");
  expect(sale).toContain("if (retailWholesale && hasLocalWindowsPrintBridge()) return;");
  expect(sale).toContain("if (hasCoreWindowsPrintAcceleration()) return;");
  expect(sale).toContain("void primeReceiptPrintFrameRef.current(receiptSession)");
  expect(sale).toContain('if(!body.error && (path==="/api/pos/payments" || path==="/api/pos/payment-notice"))');
 });
 it("extends only the authenticated foreground checkout burst, preserves single-flight and no duplicate print",()=>{
  const agent=read("components/printing/windows-native-print-agent.tsx");
  expect(agent).toContain('window.addEventListener("cpi-windows-sale-print-wake", wakeCommittedSale)');
  expect(agent).toContain('window.removeEventListener("cpi-windows-sale-print-wake", wakeCommittedSale)');
  expect(agent).toContain('authenticatedClaimReady && enrolledFastPrinter && document.visibilityState==="visible"');
  expect(agent).toContain("Math.max(immediateBurstUntil,Date.now()+5_000)");
  expect(agent).toContain("nextMs = Math.min(nextMs, 250)");
  expect(agent).toContain("if (stopped || inFlight) return;");
  expect(agent).toContain("if (spoolAccepted) throw error;");
  expect(agent).toContain("...(verifiedRwWarm?{rw_print_timing:");
 });
 it("records bounded client-only RW diagnostics without a new authorization or database round trip",()=>{
  const route=read("app/api/pos/windows-print/agent/route.ts");
  expect(route).toContain("validMs(rw.claim_ms)&&validMs(rw.spool_ms)");
  expect(route).toContain("rw.warm_requested===true&&health.data?.pos_session_id===session.id");
  expect(route).toContain('p.printer_role==="receipt"&&asRecord(p.metadata).windows_html_fast_renderer===true');
  expect(route).toContain("...coreTiming, ...rwTiming");
 });
});
