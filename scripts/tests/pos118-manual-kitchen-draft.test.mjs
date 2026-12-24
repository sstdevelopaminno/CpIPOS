import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source = readFileSync(new URL("../../apps/backoffice-web/src/components/pos/pos-sales-module.tsx", import.meta.url), "utf8");
const printUI = readFileSync(new URL("../../apps/backoffice-web/src/components/pos/pos118-checkout-print-progress.tsx", import.meta.url), "utf8");
function section(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a);
  return source.slice(a, b);
}
test("manual confirmation is scoped to exact tenant, branch and device; unknown pilot device does not autosend", () => {
  assert.match(source, /const pos118ManualKitchen = !retailWholesale && isPos118PrintScope\(\{ tenant_id: posScope.tenantId, branch_id: posScope.branchId, device_code: devicePolicy\?\.code \}\)/);
  assert.match(source, /const pos118KitchenScopeLoading = posScope.tenantId === POS118_PRINT_SCOPE.tenant_id &&\s*posScope.branchId === POS118_PRINT_SCOPE.branch_id && !devicePolicy\?\.code/);
  assert.match(source, /const suppressCashierAutoSend = pos118ManualKitchen \|\| pos118KitchenScopeLoading/);
  assert.match(source, /if \(manual \? !pos118ManualKitchen : \(suppressCashierAutoSend \|\| restaurantQrKitchenHardeningActive\)\) return null/);
  assert.match(source, /function scheduleDineInKitchenAutoSend[^]*?if \(suppressCashierAutoSendRef.current\) return/);
  assert.match(source, /if \(manual \? \(!pos118ManualKitchen \|\| !suppressCashierAutoSendRef.current\) : suppressCashierAutoSendRef.current\) return/);
});
test("single explicit staff action uses existing transaction and never auto-schedules a subsequent edit", () => {
  const confirm = section("async function confirmPos118Kitchen()", "async function runDineInKitchenAutoSend");
  assert.match(confirm, /manualKitchenLockRef.current/);
  assert.match(confirm, /buildDineInAutoSendJob\(true\)/);
  assert.match(confirm, /manualKitchenLockRef.current = true;[^]*await runDineInKitchenAutoSend\(job.table.id, true\)/);
  assert.match(confirm, /finally \{\s*manualKitchenLockRef.current = false/);
  const runner = section("async function runDineInKitchenAutoSend", "function toggleTableQrReviewItem");
  assert.match(runner, /idempotencyKey: `pos-dine-cashier-/);
  assert.match(runner, /submitOrder\(payload, \{ applyUiResult: false \}\)/);
  assert.match(runner, /else if \(!manual && !suppressCashierAutoSendRef.current\)/);
  assert.match(runner, /if \(manual\) \{\s*wakeNativePrintAgent\(\)/);
  assert.doesNotMatch(confirm, /\/api\/pos\/payments|\/reprint/);
});
test("unconfirmed cart does not silently submit or charge via checkout; unchanged bill preserves checkout route", () => {
  const checkout = section("async function handleCheckout()", "payload = buildCheckoutSubmitPayload");
  assert.match(checkout, /if \(pos118ManualKitchen && orderType === "dine_in" && hasUnconfirmedPos118KitchenCart\(\)\)/);
  assert.match(checkout, /กรุณากดยืนยันเข้าครัวก่อนชำระเงิน/);
  assert.match(checkout, /activeOrder\?\.status === "queued" && !hasUnconfirmedPos118KitchenCart\(\)/);
  assert.match(checkout, /shouldSkipDineInSubmit\(/);
  assert.match(source, /data-testid="pos118-manual-kitchen-confirm"/);
  assert.match(source, /pos118ManualKitchen && submitMessage[^]*?data-testid="pos118-checkout-feedback"[^]*?\{submitMessage\}/);
  assert.match(source, /onClick=\{\(\) => void confirmPos118Kitchen\(\)\}/);
});
test("nonmodal print status is not anchored over bottom-right payment", () => {
  assert.match(printUI, /pointer-events-none fixed top-4 left-1\/2/);
  assert.doesNotMatch(printUI, /fixed bottom-4 right-4/);
  assert.match(printUI, /pointer-events-auto mt-3 ml-auto block w-fit/);
});
