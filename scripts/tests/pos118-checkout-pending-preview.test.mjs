import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildPos118ProvisionalCheckoutPreview } from "../../apps/backoffice-web/src/components/pos/pos118-checkout-pending-preview.ts";
import { POS118_PRINT_SCOPE, isPos118PrintScope } from "../../apps/backoffice-web/src/lib/printing/pos118-checkout-print-status.ts";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const cart = Object.freeze([
  Object.freeze({ product_id: "synthetic-product", name: "ก๋วยเตี๋ยว", quantity: 2, price: 50, notes: "ไม่ใส่ผัก" }),
  Object.freeze({ product_id: "synthetic-product", name: "ก๋วยเตี๋ยว", quantity: 1, price: 60, notes: "พิเศษ" })
]);
const base = { enabled: isPos118PrintScope(POS118_PRINT_SCOPE), online: true, quickMode: "home",
  orderType: "takeaway", hasBlockingOverlay: false, items: cart };

test("exact POS-118 scope: display only immutable item identity/name and quantity for both regular restaurant modes", () => {
  const expected = { provisional: true, items: [
    { product_id: "synthetic-product", name: "ก๋วยเตี๋ยว", quantity: 2 },
    { product_id: "synthetic-product", name: "ก๋วยเตี๋ยว", quantity: 1 }
  ]};
  const preview = buildPos118ProvisionalCheckoutPreview(base);
  assert.deepEqual(preview, expected);
  assert.deepEqual(buildPos118ProvisionalCheckoutPreview({ ...base, quickMode: "dine_in", orderType: "dine_in" }), expected);
  assert.notEqual(preview.items, cart);
  assert.notEqual(preview.items[0], cart[0]);
  assert.equal("total_amount" in preview, false);
  assert.equal("price" in preview.items[0], false);
  assert.equal(cart[0].price, 50);
});

test("fail closed on other tenants, branches, devices, missing identity or disabled bridge", () => {
  for (const scope of [
    { ...POS118_PRINT_SCOPE, tenant_id: "another-tenant" },
    { ...POS118_PRINT_SCOPE, branch_id: "another-branch" },
    { ...POS118_PRINT_SCOPE, device_code: "POS-119" },
    { ...POS118_PRINT_SCOPE, device_code: undefined },
    {}
  ]) {
    assert.equal(buildPos118ProvisionalCheckoutPreview({ ...base, enabled: isPos118PrintScope(scope) }), null);
  }
  assert.equal(buildPos118ProvisionalCheckoutPreview({ ...base, enabled: false }), null);
});

test("preserve offline, empty, pending overlay, delivery, buffet and mismatched modes", () => {
  for (const overrides of [
    { online: false }, { items: [] }, { hasBlockingOverlay: true },
    { quickMode: "delivery", orderType: "delivery_manual" },
    { quickMode: "buffet_table", orderType: "dine_in" },
    { quickMode: "dine_in", orderType: "takeaway" },
    { quickMode: "home", orderType: "dine_in" }
  ]) {
    assert.equal(buildPos118ProvisionalCheckoutPreview({ ...base, ...overrides }), null);
  }
});

test("existing checkout still waits for tax, queues only existing payload, uses existing review and finally clears the provisional indicator", () => {
  const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  const handler = sales.slice(sales.indexOf("async function handleCheckout()"), sales.indexOf("async function retryPendingSubmit()"));
  const at = expression => { const index = handler.indexOf(expression); assert.ok(index >= 0, expression); return index; };
  assert.match(sales, /const pos118CheckoutPrintEnabled = !retailWholesale && isPos118PrintScope\(\{ tenant_id: posScope\.tenantId, branch_id: posScope\.branchId, device_code: devicePolicy\?\.code \}\) && hasPos118NativePrintBridge\(\)/);
  assert.match(handler, /enabled: pos118CheckoutPrintEnabled && !deviceSalesBlocked && !opticalRetailActive && startupRetailKind === null/);
  assert.ok(at("checkoutRequestLockRef.current = true") < at("provisionalPreview = buildPos118ProvisionalCheckoutPreview("));
  assert.ok(at("getCheckoutBlockingReason(") < at("provisionalPreview = buildPos118ProvisionalCheckoutPreview("));
  assert.ok(at('if (!shift || shift.status !== "open")') < at("provisionalPreview = buildPos118ProvisionalCheckoutPreview("));
  assert.ok(at("try {\n      // PR #779 phase-1 UI-only extraction") < at("provisionalPreview = buildPos118ProvisionalCheckoutPreview("));
  assert.ok(at("if (provisionalPreview) setTakeawayCreatingPreview(provisionalPreview)") < at("await refreshTaxSettings()"));
  assert.ok(at("await refreshTaxSettings()") < at("buildCheckoutSubmitPayload("));
  assert.ok(at("buildCheckoutSubmitPayload(") < at("await submitOrder(payload)"));
  assert.match(handler, /if \(orderType === "takeaway" && !provisionalPreview\)/);
  assert.match(handler, /if \(!isOnline\) \{\s*setTakeawayCreatingPreview\(null\);\s*enqueuePendingSubmit\(payload\)/);
  assert.match(handler, /const canSkipDineInSubmit = shouldSkipDineInSubmit\(/);
  assert.match(handler, /const pos118FinancialsMatch = !pos118DirectFoodEnabled \|\| matchesPos118SavedFinancials\(currentQueuedOrder, \{[\s\S]*?total: effectiveTotal, tax: effectiveTaxBreakdown.tax_total,[\s\S]*?selectedMember\?\.member_token/);
  assert.match(handler, /const canSkipPos118TakeawaySubmit=pos118DirectFoodEnabled && orderType==="takeaway" &&[\s\S]*?currentQueuedOrder\?\.order_type==="takeaway"[\s\S]*?lastCommittedCartSignature===cartSnapshotSignature &&\s*pos118FinancialsMatch/);
  assert.match(handler, /if \(\(canSkipDineInSubmit \|\| canSkipPos118TakeawaySubmit\) && currentQueuedOrder\)[\s\S]*?setReviewOrder\([\s\S]*?setTakeawayCreatingPreview\(null\)/);
  assert.match(handler, /await submitOrder\(payload\)[\s\S]*?setTakeawayCreatingPreview\(null\);\s*setReviewOrder\(/);
  assert.match(handler, /catch \(submitError\) \{\s*setTakeawayCreatingPreview\(null\)/);
  assert.match(handler, /finally \{\s*if \(provisionalPreview\) setTakeawayCreatingPreview\(null\);\s*setSubmitting\(false\);\s*checkoutRequestLockRef\.current = false/);
  assert.doesNotMatch(handler, /\/api\/pos\/custom-restaurant|\.rpc\(|wakeNativePrintAgent\(/);
});

test("pending UI has no prices, total, button or payment action; existing legacy preview stays intact", () => {
  const modal = read("apps/backoffice-web/src/components/pos/pos-payment-modals.tsx");
  const initial = modal.slice(modal.indexOf("{takeawayCreatingPreview ? ("), modal.indexOf("{reviewOrder ? ("));
  const provisional = initial.slice(initial.indexOf("takeawayCreatingPreview.provisional ? takeawayCreatingPreview.items.map"), initial.indexOf(")) : takeawayCreatingPreview.items.map"));
  assert.match(provisional, /creating-pending-\$\{item\.product_id\}-\$\{index\}/);
  assert.match(provisional, /formatQuantity\(item\.quantity\)/);
  assert.doesNotMatch(provisional, /formatMoney|item\.price|total_amount/);
  assert.match(initial, /\{!takeawayCreatingPreview\.provisional \? <div className="posui-payment-modal__total">/);
  assert.match(initial, /creating-\$\{item\.product_id\}/);
  assert.match(initial, /formatMoney\(takeawayCreatingPreview\.total_amount\)/);
  assert.doesNotMatch(initial, /<button|onClick=|onSubmit=/);
  assert.match(initial, /aria-busy=\{takeawayCreatingPreview\.provisional \? true : undefined\}/);
});
