import { describe, expect, it } from "vitest";
import { renderPaymentNoticeHtml } from "../../src/lib/printing/payment-notice-html-template";

describe("payment notice thermal safe area", () => {
  const input = {
    storeName: "ร้านทดสอบ", branchName: "สาขาทดสอบ", sellerName: "Cashier",
    orderNo: "DIN-TEST-0001", createdAtIso: "2026-11-30T02:00:00Z",
    items: [{ name: "Long English and Thai product name รายการทดสอบ", quantity: 1, unitPrice: 1234.56, lineTotal: 1234.56 }],
    discountAmount: 0, totalAmount: 1234.56
  };
  it.each([[58, 45], [80, 56]] as const)("uses the standard receipt safe ink width on %i mm", (paper, width) => {
    const html = renderPaymentNoticeHtml({ ...input, paperWidthMm: paper });
    expect(html).toContain("@page { size: " + paper + "mm auto;");
    expect(html).toContain("--notice-printable-width-mm: " + width);
    expect(html).toContain("width: " + width + "mm; margin: 0 0 0 1mm;");
    expect(html).toContain(".meta, .summary-line { display: table; table-layout: fixed; width: 100%;");
    expect(html).toContain("overflow-wrap: anywhere; word-break: break-word;");
    expect(html).toContain("1,234.56");
    expect(html).toContain("ยังไม่ใช่ใบเสร็จรับเงิน");
    expect(html).not.toContain('class="qr"');
  });
  it.each(["coreThermal", "rwThermal"] as const)("centers an 80mm %s notice and allocates more width to metadata values", profile => {
    const html = renderPaymentNoticeHtml({ ...input, paperWidthMm: 80, [profile]: {}, qrDataUri: "data:image/png;base64,YWJj" });
    expect(html).toContain("--notice-printable-width-mm: 68");
    expect(html).toContain("width: 68mm; margin: 0 0 0 6mm;");
    expect(html).toContain("grid-template-columns:minmax(0,35%) minmax(0,1fr)");
    expect(html).toContain("data:image/png;base64,YWJj");
    expect(html).toContain("1,234.56");
  });
  it("preserves explicit device calibration and its signed offset", () => {
    const html = renderPaymentNoticeHtml({ ...input, paperWidthMm: 80, coreThermal: { thermalPrintableWidthMm: 60, thermalOffsetMm: -2 } });
    expect(html).toContain("width: 60mm; margin: 0 0 0 8mm;");
  });
  it.each([58, 80] as const)("preserves the supplied QR on %i mm", paper => {
    const html = renderPaymentNoticeHtml({ ...input, paperWidthMm: paper, qrDataUri: "data:image/png;base64,YWJj" });
    expect(html).toContain('class="qr"');
    expect(html).toContain("data:image/png;base64,YWJj");
    expect(html).toContain("1,234.56");
  });
});
