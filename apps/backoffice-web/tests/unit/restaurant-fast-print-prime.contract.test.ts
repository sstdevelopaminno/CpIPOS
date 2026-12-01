import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
const sales = readFileSync(resolve(process.cwd(), "src/components/pos/pos-sales-module.tsx"), "utf8");
const agent = readFileSync(resolve(process.cwd(), "src/components/printing/windows-native-print-agent.tsx"), "utf8");
const route = readFileSync(resolve(process.cwd(), "src/app/api/pos/windows-print/agent/route.ts"), "utf8");
describe("restaurant checkout fast print prime", () => {
  it("primes the existing Windows agent before payment and notice requests", () => {
    expect(sales).toContain('window.dispatchEvent(new Event("cpi-windows-fast-print-prime"))');
    expect(sales).toContain('typeof window !== "undefined" && hasLocalWindowsPrintBridge()');
    for (const fn of ["openCashPaymentPopup", "openTransferPaymentPopup", "confirmCashPayment", "confirmTransferPayment", "printTransferPaymentNotice"]) {
      const start = sales.indexOf("function " + fn + "(");
      expect(start).toBeGreaterThan(-1);
      const body = sales.slice(start, sales.indexOf("\n  }", start));
      expect(body).toContain("primeWindowsCheckoutPrint()");
    }
  });
  it("permits device-scoped fast wake without enabling unsupported warm HTML on an older bridge", () => {
    expect(route).toContain("metadata.windows_receipt_fast_wake === true && metadata.windows_fast_idle_poll_ms === 5000");
    expect(route).toContain("fast_wake: fastWake");
    expect(route).toContain('metadata.target_runtime === "windows_native"');
    expect(agent).toContain("enrolledFastPrinter = response.prewarm_fast_html === true || response.fast_wake === true;");
    expect(agent).toContain("if (response.prewarm_fast_html === true && !warmRequested)");
    expect(route).toContain("meta.windows_html_fast_renderer === true || (coreWarmRenderer&&meta.windows_html_fast_renderer!==false)");
    expect(route).toContain("supportsCoreWindowsWarmRenderer(health.data?.runtime_version)");
    expect(route).toContain("health.data?.pos_session_id===session.id");
    expect(route).toContain("Boolean(assignedProfile&&profileAllowsWarm(assignedProfile))");
    const capability = readFileSync(resolve(process.cwd(), "src/lib/printing/windows-core-print-scope.ts"), "utf8");
    expect(capability).toContain('return version==="cpipos-windows-native-bridge-0.2.6"');
  });
  it("preserves authenticated opt-in, visible cashier and serial claim guards", () => {
    expect(agent).toContain("!enrolledFastPrinter || authenticatedFastIdlePollMs !== 5000");
    expect(agent).toContain('document.visibilityState !== "visible"');
    expect(agent).toContain("if (stopped || inFlight) return;");
    expect(agent).toContain("alreadyAttempted(job.id)");
    expect(agent).toContain("markAttempted(job.id)");
    expect(agent).toContain("if (spoolAccepted) throw error;");
  });
});
