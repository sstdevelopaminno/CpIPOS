import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("printer test failure history contract", () => {
  it("records rejected tests under the existing database-supported event type, retaining the failed outcome and error code", () => {
    const route = read("src/app/api/backoffice/printers/test/route.ts");
    expect(route).toContain('recordPrinterDeviceActionHistory(auth, printerId, "test_print_requested", { source: "printer_settings_v3", outcome: "failed", error_code:');
    expect(route).not.toContain('recordPrinterDeviceActionHistory(auth, printerId, "test_print_failed",');
    expect(route).toContain('throw new Error("printer_agent_offline")');
    expect(route).toContain('fail("printer_agent_offline",');
    expect(route).toContain('PRINT_AGENT_FRESH_MS = 5 * 60 * 1000');
  });
  it("distinguishes rejected test requests in the history UI", () => {
    const ui = read("src/components/backoffice/printer-connection-manager-v3.tsx");
    expect(ui).toContain('item.event_type === "test_print_requested" && item.details?.outcome === "failed" ? "test_print_failed" : item.event_type');
  });
});
