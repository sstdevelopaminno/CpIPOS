import { describe, expect, it } from "vitest";
import { getPreparedCustomPaymentAmount } from "../../src/lib/prepared-custom-payment";

const request = {
  id: "request-a", status: "pending", kind: "payment_notice", package_code: "custom",
  package_id: "package-a", created_by_it: true, has_evidence: false, amount: null,
  expected_amount: 5350, currency: "THB", billing_interval: "monthly"
};
const due = {
  status: "pending", support_required: false, open_request_id: "request-a",
  open_request_status: "pending", outstanding: 5350, currency: "THB",
  billing_interval: "monthly"
};

describe("IT-prepared current CUSTOM payment", () => {
  it("uses the approved existing invoice during first-payment grace, not trial price 0", () => {
    expect(getPreparedCustomPaymentAmount(request, due, "package-a")).toBe(5350);
  });
  it("accepts another tenant's own approved amount without hardcoded pricing", () => {
    expect(getPreparedCustomPaymentAmount(
      { ...request, id: "request-b", expected_amount: 3745 },
      { ...due, open_request_id: "request-b", outstanding: 3745 }, "package-a"
    )).toBe(3745);
  });
  it("allows a matching under-review request only when no evidence has been submitted", () => {
    expect(getPreparedCustomPaymentAmount({ ...request, status: "under_review" },
      { ...due, open_request_status: "under_review" }, "package-a")).toBe(5350);
  });
  for (const [label, patch] of [
    ["other request", { id: "different-request" }],
    ["different package", { package_id: "different-package" }],
    ["fixed plan", { package_code: "growth" }],
    ["not IT approved", { created_by_it: false }],
    ["already uploaded", { has_evidence: true }],
    ["reported", { amount: 5350 }],
    ["approved", { status: "approved" }],
    ["quote", { kind: "custom_quote_request" }],
    ["wrong currency", { currency: "USD" }],
    ["wrong interval", { billing_interval: "yearly" }],
    ["zero", { expected_amount: 0 }],
    ["different amount", { expected_amount: 5000 }],
    ["missing amount", { expected_amount: null }]
  ] as const) {
    it("rejects " + label, () => {
      expect(getPreparedCustomPaymentAmount({ ...request, ...patch }, due, "package-a")).toBeNull();
    });
  }
  it("fails closed on missing canonical state, support lock, and mismatched outstanding", () => {
    expect(getPreparedCustomPaymentAmount(request, null, "package-a")).toBeNull();
    expect(getPreparedCustomPaymentAmount(request, { ...due, support_required: true }, "package-a")).toBeNull();
    expect(getPreparedCustomPaymentAmount(request, { ...due, status: "support_required" }, "package-a")).toBeNull();
    expect(getPreparedCustomPaymentAmount(request, { ...due, outstanding: 0 }, "package-a")).toBeNull();
    expect(getPreparedCustomPaymentAmount(request, { ...due, outstanding: 5350.01 }, "package-a")).toBeNull();
    expect(getPreparedCustomPaymentAmount(request, due, null)).toBeNull();
  });
});
