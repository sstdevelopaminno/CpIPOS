import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { hasCoreWindowsPrintAcceleration, setCoreWindowsPrintAcceleration, getCoreWindowsReceiptProfile } from "@/lib/printing/windows-local-printer-test";

afterEach(()=>{
  setCoreWindowsPrintAcceleration(false);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Core Windows print acceleration",()=>{
  it("defaults off without an authenticated core capability and expires",()=>{
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.stubGlobal("window",{CpIPOSWindowsRuntime:{bridge_token:"test-core-token"}});
    expect(hasCoreWindowsPrintAcceleration()).toBe(false);
    setCoreWindowsPrintAcceleration(true);
    expect(hasCoreWindowsPrintAcceleration()).toBe(true);
    vi.setSystemTime(45_001);
    expect(hasCoreWindowsPrintAcceleration()).toBe(false);
  });
  it("rejects a changed bridge token and revokes the hint on cleanup",()=>{
    const runtime={bridge_token:"test-core-token"};
    vi.stubGlobal("window",{CpIPOSWindowsRuntime:runtime});
    setCoreWindowsPrintAcceleration(true);
    runtime.bridge_token="different-token";
    expect(hasCoreWindowsPrintAcceleration()).toBe(false);
    setCoreWindowsPrintAcceleration(false);
    expect(hasCoreWindowsPrintAcceleration()).toBe(false);
  });
  it("accepts only the current authenticated core printer and its configured width",()=>{
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const runtime={bridge_token:"test-core-token",windows_printer:"XP-80"};
    vi.stubGlobal("window",{CpIPOSWindowsRuntime:runtime});
    const profile={printerName:"XP-80",paper:80 as const,width:68,left:0,prewarm:true,coreWindows:true,coreWarm:true};
    setCoreWindowsPrintAcceleration(false,profile);
    expect(getCoreWindowsReceiptProfile()).toBeNull();
    setCoreWindowsPrintAcceleration(true,{...profile,coreWindows:false});
    expect(getCoreWindowsReceiptProfile()).toBeNull();
    setCoreWindowsPrintAcceleration(true,profile);
    expect(getCoreWindowsReceiptProfile()).toEqual(profile);
    runtime.windows_printer="other";
    expect(getCoreWindowsReceiptProfile()).toBeNull();
    runtime.windows_printer="XP-80";
    vi.setSystemTime(45001);
    expect(getCoreWindowsReceiptProfile()).toBeNull();
  });
  it("retains the non-core debounce and serial print guards",()=>{
    const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
    const sale=read("components/pos/pos-sales-module.tsx");
    const worker=read("components/printing/windows-native-print-agent.tsx");
    const route=read("app/api/pos/windows-print/agent/route.ts");
    expect(sale).toContain("hasCoreWindowsPrintAcceleration() ? 400 : DINE_IN_KITCHEN_AUTO_SEND_DELAY_MS");
    expect(sale).toContain("tableQrPollNowRef.current?.()");
    expect(sale).toContain("hasCoreWindowsPrintAcceleration() ? 0 : 2500");
    expect(sale).toContain("setInterval(() => void pollTableQrOrders(), 10000)");
    expect(sale).toContain("if (hasCoreWindowsPrintAcceleration()) return;\n    void primeReceiptPrintFrameRef.current".replace("\\n","\n"));
    expect(read("lib/printing/windows-local-printer-test.ts")).toContain("candidateHtml.length<=250_000?candidateHtml:printableHtml");
    expect(worker).toContain("response.core_warm_renderer === true && response.prewarm_fast_html === true");
    expect(worker).toContain("verifiedCoreWarm: authenticatedCoreWarmRenderer && job.fast_html === true");
    expect(worker).toContain("if (stopped || inFlight) return;");
    expect(worker).toContain("if (spoolAccepted) throw error;");
    expect(route).toContain("coreWindowsRendererHint(session.tenant_id)");
    expect(route).toContain("health.data?.pos_session_id===session.id");
  });
});
