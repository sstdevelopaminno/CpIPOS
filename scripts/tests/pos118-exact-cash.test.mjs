import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const sales = readFileSync("apps/backoffice-web/src/components/pos/pos-sales-module.tsx", "utf8");
const modal = readFileSync("apps/backoffice-web/src/components/pos/pos-payment-modals.tsx", "utf8");

// Exercise the deployed validation path itself, ending before the first side
// effect: no real order, payment, network, or printer is involved.
function gate({ scoped = true, due = 50, state = "50.00", rendered = "50.00", busy = false, saving = false, inFlight = false, online = true } = {}) {
  const sanitize = sales.match(/function sanitizeCashInput\(value: string\): string \{[\s\S]*?\n\}/)?.[0];
  assert.ok(sanitize);
  const start = sales.indexOf("  async function confirmCashPayment(renderedCashInput?: string) {");
  const end = sales.indexOf("    primeWindowsCheckoutPrint();", start);
  assert.ok(start >= 0 && end > start);
  const prefix = sales.slice(start, end).replace("async function confirmCashPayment(renderedCashInput?: string)", "function confirmCashPayment(renderedCashInput)");
  const errors = [];
  const context = {
    cashReviewOrder: { total_amount: due }, cashSubmitting: busy, receiptSaving: saving,
    pos118CheckoutPrintEnabled: scoped, pos118CashConfirmInFlight: { current: inFlight },
    isOnline: online, cashReceivedInput: state, rendered,
    setCashError: e => errors.push(e), setCashNoticeMessage: e => errors.push(e),
    localSaleLabel: (th) => th, text: { cashInsufficient: "insufficient", stillOffline: "offline" },
  };
  const result = vm.runInNewContext(sanitize.replace("(value: string): string", "(value)") + "\n" + prefix +
    "\nreturn { received, change: Math.max(0, received - cashReviewOrder.total_amount) };\n}\nconfirmCashPayment(rendered);", context);
  return { result: result && JSON.parse(JSON.stringify(result)), errors };
}

test("exact cash and decimal cash pay the displayed due amount without changing it first", () => {
  assert.deepEqual(gate().result, { received: 50, change: 0 });
  assert.deepEqual(gate({ due: 124.37, state: "124.37", rendered: "124.37" }).result, { received: 124.37, change: 0 });
  assert.deepEqual(gate({ state: "100.00", rendered: "100.00" }).result, { received: 100, change: 50 });
});
test("scoped cash confirmation uses the rendered input; other devices still use their original state", () => {
  assert.deepEqual(gate({ state: "100.00", rendered: "50.00" }).result, { received: 50, change: 0 });
  assert.deepEqual(gate({ scoped: false, state: "100.00", rendered: "50.00" }).result, { received: 100, change: 50 });
});
test("cash less than due, empty cash, offline and in-flight are not accepted", () => {
  for (const options of [{ rendered: "49.99" }, { rendered: "" }, { online: false }, { busy: true }, { inFlight: true }]) {
    assert.equal(gate(options).result, undefined);
  }
  assert.deepEqual(gate({ rendered: "49.99" }).errors, ["insufficient", "insufficient"]);
  assert.deepEqual(gate({ online: false }).errors, ["offline"]);
  assert.match(gate({ saving: true }).errors[0], /กำลังบันทึก/);
});
test("exact shortcut selects the amount without charging and confirm carries the displayed value", () => {
  assert.match(modal, /pos118ExactCash = false/);
  assert.match(modal, /pos118ExactCash && cashReviewOrder\.total_amount > 0 \? \(\s*<button[^>]*type="button"[^>]*onClick=\{\(\) => onApplyQuickCashAmount\(cashReviewOrder\.total_amount\)\}/);
  assert.match(modal, /onConfirmCash\(pos118ExactCash \? cashReceivedInput : undefined\)/);
  assert.match(sales, /pos118ExactCash=\{pos118CheckoutPrintEnabled\}/);
  assert.match(sales, /cashSubmitting=\{cashSubmitting \|\| \(pos118CheckoutPrintEnabled && receiptSaving\)\}/);
});
test("single-flight begins before the existing API await and unlocks in finally; payment route stays unchanged", () => {
  const handler = sales.slice(sales.indexOf("  async function confirmCashPayment("), sales.indexOf("  const paymentNoticeQrDataUriCacheRef"));
  const lock = handler.indexOf("pos118CashConfirmInFlight.current = true");
  const request = handler.indexOf('"/api/pos/payments"');
  assert.ok(lock >= 0 && request > lock);
  assert.match(handler, /finally \{\s*pos118CashConfirmInFlight\.current = false;\s*setCashSubmitting\(false\);/);
  assert.equal(handler.match(/"\/api\/pos\/payments"/g)?.length, 1);
  assert.match(handler, /payment_lines: \[\{ method: "cash", amount: cashReviewOrder\.total_amount \}\]/);
});
test("previous print progress cannot intercept a new review, cash or transfer modal", () => {
  assert.match(sales, /!reviewOrder && !cashReviewOrder && !transferReviewOrder && \(\s*pos118ReceiptPrint\.visible/);
  assert.match(sales, /usePos118CheckoutPrint\(pos118CheckoutPrintEnabled, "receipt"\)/);
  assert.match(sales, /usePos118CheckoutPrint\(pos118NoticeDisplayEnabled, "notice"\)/);
  assert.match(sales, /const pos118NoticeDisplayEnabled = !retailWholesale && isPos118PrintScope\(\{ tenant_id: posScope\.tenantId, branch_id: posScope\.branchId, device_code: devicePolicy\?\.code \}\)/);
  assert.match(sales, /pos118NoticeStatus=\{pos118NoticeDisplayEnabled && transferReviewOrder && \(paymentNoticeSubmitting \|\| pos118NoticePrint\.visible\?\.attempt\.orderId === transferReviewOrder\.order_id\)/);
  const ui = readFileSync("apps/backoffice-web/src/components/pos/pos118-checkout-print-progress.tsx", "utf8");
  // POS-118 print progress is moved away from the checkout button; the
  // overlay body remains click-through and only the compact dismiss button is interactive.
  assert.match(ui, /pointer-events-none fixed top-4 left-1\/2 -translate-x-1\/2/);
  assert.doesNotMatch(ui, /pointer-events-none fixed bottom-4 right-4/);
  assert.match(ui, /pointer-events-auto mt-3 ml-auto block w-fit/);
  assert.match(sales, /isPos118PrintScope\(\{ tenant_id: posScope\.tenantId, branch_id: posScope\.branchId, device_code: devicePolicy\?\.code \}\) && hasPos118NativePrintBridge\(\)/);
});
