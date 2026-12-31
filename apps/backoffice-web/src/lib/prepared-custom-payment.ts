// The exact existing IT invoice is the authority, never the free Trial price.
type PreparedRequest = {
  id: string; status: string; kind: string; package_code: string; package_id: string | null;
  created_by_it: boolean; has_evidence: boolean; amount: number | null;
  expected_amount: number | null; currency: string; billing_interval: string;
};
type BillingDue = {
  status: string; support_required: boolean; open_request_id: string | null;
  open_request_status: string | null; outstanding: number; currency: string; billing_interval: string;
};

export function getPreparedCustomPaymentAmount(
  request: PreparedRequest | null | undefined,
  due: BillingDue | null | undefined,
  currentPackageId: string | null
): number | null {
  if (!request || !currentPackageId || request.package_id !== currentPackageId ||
      request.package_code !== "custom" || request.kind !== "payment_notice" ||
      !request.created_by_it || request.has_evidence || request.amount !== null ||
      !["pending", "under_review"].includes(request.status)) return null;
  if (!due || due.support_required !== false || due.status === "support_required" ||
      due.open_request_id !== request.id || due.open_request_status !== request.status ||
      due.currency !== request.currency || due.billing_interval !== request.billing_interval) return null;
  const expected = request.expected_amount;
  const outstanding = due.outstanding;
  if (expected === null || !Number.isFinite(expected) || expected <= 0 ||
      !Number.isFinite(outstanding) || outstanding <= 0 ||
      Math.round(expected * 100) !== Math.round(outstanding * 100)) return null;
  return expected;
}
