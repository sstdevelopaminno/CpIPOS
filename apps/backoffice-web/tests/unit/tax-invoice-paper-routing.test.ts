import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { resolveRoutes, enqueue, processJob } = vi.hoisted(() => ({
  resolveRoutes: vi.fn(), enqueue: vi.fn(), processJob: vi.fn()
}));
vi.mock("@/lib/env", () => ({ readEnv: () => "1" }));
vi.mock("@/lib/printing/printer-routing-service", () => ({ resolvePrinterRoutes: resolveRoutes }));
vi.mock("@/lib/printing/print-service", () => ({ enqueuePrintJob: enqueue, processPrintJob: processJob }));
import { queueRoutedTaxInvoice } from "@/lib/printing/tax-invoice-print-service";
type Input = Parameters<typeof queueRoutedTaxInvoice>[0];
const input: Input = {
  auth: { tenantId: "tenant-a", branchId: "branch-a" } as Input["auth"],
  runtimeDeviceCode: "POS001", invoiceId: "invoice-a", invoiceNo: "TAX-00001",
  issuedAt: "2026-12-08T00:00:00Z", orderId: "order-a",
  seller: { display_name: "ผู้ขาย", tax_id: "0125561003169", branch_no: "00000", address: "ที่อยู่", phone: "" },
  buyer: { entity_type: "company", display_name: "ผู้ซื้อ", tax_id: "0125561003169", address_line: "ที่อยู่", subdistrict: "ลาดพร้าว", district: "ลาดพร้าว", province: "กรุงเทพมหานคร", postal_code: "10230" },
  order: { order_id: "order-a", order_no: "00001", created_at: "2026-12-08T00:00:00Z", paid_at: null, subtotal: 100, discount_amount: 0, tax_total: 7, grand_total: 107, paid_total: 107, customer_name: null },
  items: [{ name: "สินค้า", quantity: 1, unit_price: 100, line_total: 100 }],
  tax: { source: "order_snapshot", tax_total: 7, lines: [], warning: null }
};
function route(paper: 58 | 80, runtime: "windows_native" | "android_native") {
  return { printer: { id: runtime + paper, paper_width_mm: paper, metadata: { target_runtime: runtime, print_mode: "agent" } }, printerDeviceId: runtime + paper, runtimeDeviceCode: "POS001", purpose: "reprint", zoneKey: "", copies: 1, isDefault: true, source: "assignment" };
}
beforeEach(() => {
  vi.clearAllMocks();
  enqueue.mockResolvedValue({ id: "queued" });
});
describe("tax invoice paper width binding at queue boundary", () => {
  it.each(["windows_native", "android_native"] as const)("binds each %s route to its own configured media width", async runtime => {
    resolveRoutes.mockResolvedValue([route(58, runtime), route(80, runtime)]);
    const result = await queueRoutedTaxInvoice(input);
    expect(resolveRoutes).toHaveBeenCalledWith({ auth: input.auth, runtimeDeviceCode: "POS001", purpose: "reprint", fallbackPurposes: ["receipt"], legacyRole: "receipt" });
    expect(result.paper_widths).toEqual([58, 80]);
    expect(enqueue).toHaveBeenCalledTimes(2);
    for (const [i, paper] of ([58, 80] as const).entries()) {
      const job = enqueue.mock.calls[i][0];
      expect(job.printer.paper_width_mm).toBe(paper);
      expect(job.metadata.paper_width_mm).toBe(paper);
      expect(job.metadata.payload_html).toContain("@page{size:" + paper + "mm auto;margin:0}");
      expect(job.metadata.payload_html).toContain("max-width:" + (paper === 80 ? 68 : 45) + "mm;margin:0 auto");
      expect(job.metadata.payload_html).toContain('data-paper-width-mm="' + paper + '"');
      expect(job.metadata.payload_html).not.toContain("@page{size:" + (paper === 80 ? 58 : 80) + "mm");
      expect(job.payloadJson.total_amount).toBe(107);
    }
    expect(processJob).not.toHaveBeenCalled();
  });
  it("uses only the exact assigned Windows device calibration, not another station or Android", async () => {
    const calibrated = (runtime: "windows_native" | "android_native", device: string) => {
      const r = route(80, runtime);
      return {...r, printer:{...r.printer,metadata:{...r.printer.metadata,windows_device_code:device,windows_receipt_printable_mm:62,windows_receipt_offset_mm:-3.5}}};
    };
    resolveRoutes.mockResolvedValue([calibrated("windows_native","POS001"),calibrated("windows_native","OTHER"),calibrated("android_native","POS001")]);
    await queueRoutedTaxInvoice(input);
    const [a,b,c] = enqueue.mock.calls.map(call=>call[0].metadata.payload_html);
    expect(a).toContain("max-width:62mm");
    expect(a).toContain("margin-left:min(5.5mm,max(0mm,calc(100% - 62mm - 1mm)))");
    for (const html of [b,c]) { expect(html).toContain("max-width:68mm"); expect(html).not.toContain("margin-left:min("); }
  });
  it("does not enqueue to a guessed printer when no scoped route exists", async () => {
    resolveRoutes.mockResolvedValue([]);
    await expect(queueRoutedTaxInvoice(input)).rejects.toThrow("receipt_printer_not_configured");
    expect(enqueue).not.toHaveBeenCalled();
  });
});
