import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("CORE paid checkout print latency P0",()=>{
 it("preloads only the bundled logo at checkout with bounded size, time and lossless PNG fallback",()=>{
  const local=read("lib/printing/windows-local-printer-test.ts");
  expect(local).toContain("const CORE_SALE_LOGO_WAIT_MS=120");
  expect(local).toContain("for(const maxPx of [320,256,192])");
  expect(local).toContain('image.src="/brand/cpipos-logo.png"');
  expect(local).toContain('data.length<=80_000&&data.startsWith("data:image/png;base64,")');
  expect(local).toContain("candidateHtml.length<=250_000?candidateHtml:printableHtml");
  expect(local).toContain("if(hasCoreWindowsPrintAcceleration())void prepareCoreSaleReceiptLogo()");
  expect(read("components/pos/pos-sales-module.tsx")).toContain("primeCoreSaleReceiptLogo();");
 });
 it("only uses the new fallback for paid authenticated CORE HTML, not reprint or RW",()=>{
  const local=read("lib/printing/windows-local-printer-test.ts");
  expect(local).toContain('options.verifiedCoreSale===true&&options.verifiedCoreWarm===true&&options.reprint!==true&&options.renderMode!=="native_text"');
  const agent=read("components/printing/windows-native-print-agent.tsx");
  expect(agent).toContain('job.kind==="html"&&job.sale_receipt===true&&job.reprint!==true&&authenticatedCoreWarmRenderer&&job.fast_html===true');
  expect(local).toContain("if (options.orderNo && options.reprint !== true) reserveUniqueWindowsSaleReceipt(options.orderNo)");
 });
 it("extends checkout-only foreground burst without changing normal idle cadence or spool ordering",()=>{
  const agent=read("components/printing/windows-native-print-agent.tsx");
  const wake=agent.slice(agent.indexOf("function wakeCommittedSale()"),agent.indexOf("function onVisibilityChange()"));
  expect(wake).toContain('authenticatedClaimReady&&authenticatedCoreWarmRenderer&&document.visibilityState==="visible"');
  expect(wake).toContain("Math.max(immediateBurstUntil,Date.now()+8_000)");
  expect(agent).toContain("if (stopped || inFlight) return;");
  expect(agent).toContain("if (spoolAccepted) throw error;");
  expect(agent).toContain("nextMs = Math.min(nextMs, 250)");
  expect(agent).toContain("nextMs = 0;");
 });
 it("records optional client-only logo diagnostics within existing validated timing",()=>{
  const server=read("app/api/pos/windows-print/agent/route.ts");
  expect(server).toContain('typeof timing.sale_logo_embedded==="boolean"');
  expect(server).toContain("validMs(timing.claim_ms)&&validMs(timing.spool_ms)");
  expect(server).toContain("health.data?.pos_session_id===session.id");
 });
});
