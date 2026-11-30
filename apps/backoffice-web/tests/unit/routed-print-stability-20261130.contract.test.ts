import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../src/lib/printing/routed-print-service.ts", import.meta.url), "utf8");
const block = (start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start) + start.length));

describe("routed print stability", () => {
  it("uses the actual receipt or report profile role for confirmed reports", () => {
    const summary = source.slice(source.indexOf("export async function queueRoutedSalesSummaryReport"));
    expect(summary).toContain('route.printer.printer_role === "receipt" || route.printer.printer_role === "report"');
    expect(summary).toContain("printerRole: route.printer.printer_role");
    expect(summary).not.toContain('printerRole: "report"');
    expect(summary).toContain('document_type: "sales_summary_report"');
    expect(summary).toContain('meta.target_runtime !== "windows_native"');
    expect(summary).toContain("route.runtimeDeviceCode === safeCode");
  });
  it("queues only one report per explicit confirmation and disables automatic retry after uncertain outcome", () => {
    const summary = source.slice(source.indexOf("export async function queueRoutedSalesSummaryReport"));
    expect(summary).toContain("copies: 1");
    expect(summary).toContain('idempotencyKey: "sales-summary:" + args.requestId');
    expect(summary).toContain("maxRetryCount: 1");
    expect(source).toContain("maxRetryCount: args.maxRetryCount");
  });
  it("deduplicates original receipts by order and preserves explicit reprints", () => {
    const sale = block("export async function queueRoutedSalesReceipt", "export async function queueRoutedPaymentNotice");
    expect(sale).toContain('idempotencyKey: `sales-receipt:${args.order.id}`');
    expect(source.match(/sales-receipt:/g)).toHaveLength(1);
    expect(source).toContain('request_source: "receipt_history_reprint"');
    expect(source).toContain('copy:${args.copy}');
    expect(source).toContain('printer:${args.route.printer.id}');
  });
  it("retains Windows single submission and acknowledgement recovery", () => {
    const worker = readFileSync(new URL("../../src/components/printing/windows-native-print-agent.tsx", import.meta.url), "utf8");
    expect(worker).toContain("confirmWindowsSpoolAck");
    expect(worker).toContain("A lost ACK is not a failed physical submission");
  });
});
