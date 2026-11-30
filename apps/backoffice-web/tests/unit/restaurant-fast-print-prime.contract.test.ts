import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
const sales = readFileSync(resolve(process.cwd(), "src/components/pos/pos-sales-module.tsx"), "utf8");
const agent = readFileSync(resolve(process.cwd(), "src/components/printing/windows-native-print-agent.tsx"), "utf8");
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
  it("preserves authenticated opt-in, visible cashier and serial claim guards", () => {
    expect(agent).toContain("!enrolledFastPrinter || authenticatedFastIdlePollMs !== 5000");
    expect(agent).toContain('document.visibilityState !== "visible"');
    expect(agent).toContain("if (stopped || inFlight) return;");
    expect(agent).toContain("alreadyAttempted(job.id)");
    expect(agent).toContain("markAttempted(job.id)");
    expect(agent).toContain("if (spoolAccepted) throw error;");
  });
});
