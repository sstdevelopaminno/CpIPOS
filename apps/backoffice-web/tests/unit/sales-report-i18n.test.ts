import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { salesReportLabels, salesReportText, salesReportPayment, salesReportStatus, salesPrintError } from "../../src/lib/sales-report-i18n";

describe("sales report TH / EN / LO localization", () => {
  it("translates every declared UI label without Thai fallback in EN or LO", () => {
    for (const [thai, translations] of Object.entries(salesReportLabels)) {
      expect(salesReportText("th", thai)).toBe(thai);
      expect(salesReportText("en", thai)).toBe(translations.en);
      expect(salesReportText("lo", thai)).toBe(translations.lo);
      expect(translations.en).not.toMatch(/[\u0e00-\u0e7f]/);
      expect(translations.lo).not.toMatch(/[\u0e00-\u0e7f]/);
      expect(translations.lo).toMatch(/[\u0e80-\u0eff]/);
    }
    expect(salesReportText("en", "สรุปยอดขาย")).toBe("Sales Summary");
    expect(salesReportText("en", "สรุปกะ")).toBe("Shift Summary");
  });
  it("covers every literal dashboard translation call", () => {
    const source = readFileSync(resolve(process.cwd(), "src/components/pos-preview/pos-sales-summary-dashboard.tsx"), "utf8");
    expect(source).not.toContain("loUi(");
    const keys = Array.from(source.matchAll(/(?:ui\(|salesReportText\(lang,\s*)"([^"]+)"/g), match => match[1]);
    expect(keys.length).toBeGreaterThan(45);
    for (const key of keys) expect(salesReportLabels).toHaveProperty(key);
  });
  it("uses stable payment and status codes including split and unpaid transactions", () => {
    expect(salesReportPayment("en", "cash", "เงินสด")).toBe("Cash");
    expect(salesReportPayment("en", "cash", "หลายช่องทาง")).toBe("Multiple payment methods");
    expect(salesReportPayment("en", "other", "ยังไม่ชำระ")).toBe("Unpaid");
    expect(salesReportPayment("lo", "other")).toBe("ອື່ນໆ");
    expect(salesReportStatus("en", "completed")).toBe("Completed");
    expect(salesReportStatus("lo", "cancelled")).toBe("ຍົກເລີກ");
  });
  it("provides localized actionable print errors without raw server text", () => {
    expect(salesPrintError("en", "sales_print_preview_stale", "queue")).toContain("Refresh");
    expect(salesPrintError("lo", "sales_print_no_data", "preview")).toMatch(/[\u0e80-\u0eff]/);
    expect(salesPrintError("en", "unexpected private details", "preview")).toBe("Unable to prepare report preview.");
    expect(salesPrintError("th", "invalid_year", "preview")).toBe("กรุณาระบุปี ค.ศ. 4 หลัก");
  });
});
