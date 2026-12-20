// A cart signature alone cannot prove an already-saved pilot bill has the
// current discount, tax and member selection. Compare the server totals too.
export function matchesPos118SavedFinancials(
  saved: { total_amount?: number; tax_total?: number | null; member_code?: string | null } | null,
  expected: { total: number; tax: number; memberCode: string | null }
): boolean {
  return saved !== null && typeof saved.total_amount === "number" && Number.isFinite(saved.total_amount) &&
    typeof saved.tax_total === "number" && Number.isFinite(saved.tax_total) &&
    Number.isFinite(expected.total) && Number.isFinite(expected.tax) &&
    Math.abs(saved.total_amount - expected.total) < 0.005 &&
    Math.abs(saved.tax_total - expected.tax) < 0.005 &&
    String(saved.member_code ?? "") === String(expected.memberCode ?? "");
}
