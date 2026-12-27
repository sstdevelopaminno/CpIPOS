import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../../apps/backoffice-web/src/components/pos/pos-sales-module.tsx", import.meta.url), "utf8");
const start = src.indexOf("function canReturnToPos118TableBrowser()");
const end = src.indexOf("function renderPos118SelectTableButton()", start);
assert.ok(start >= 0 && end > start);
const action = src.slice(start, end);
const button = src.slice(end, src.indexOf("// Use the existing authenticated drawer action", end));

function scenario(overrides = {}) {
  const calls = [];
  const context = vm.createContext({
    pos118ManualKitchen: true, isTableSalesMode: mode => ["dine_in", "buffet_table"].includes(mode),
    quickMode: "dine_in", showTableBrowser: false, orderType: "dine_in", isBusy: false,
    tableSwitching: false, tableMoveBusy: false, hasBlockingPaymentOverlay: false,
    checkoutRequestLockRef: { current: false }, manualKitchenLockRef: { current: false },
    pendingRestoreTableId: null, selectedTableRef: { current: { id: "table-a" } },
    activeOrder: { id: "existing-bill" }, cartRef: { current: [{ id: "draft-line" }] },
    invalidateTableUiContext: () => calls.push("invalidate-old-table"),
    setCartDrawerOpen: open => calls.push(["cart-drawer", open]),
    returnToDineInTableBrowserKeepingBill: () => calls.push("return-keeping-bill"),
    ...overrides
  });
  vm.runInContext(action, context);
  return { calls, canReturn: () => vm.runInContext("canReturnToPos118TableBrowser()", context),
    click: () => vm.runInContext("returnToPos118TableBrowser()", context) };
}

test("POS-118 selected table and its draft return through the original keeping-bill action", () => {
  for (const quickMode of ["dine_in", "buffet_table"]) {
    const s = scenario({ quickMode });
    assert.equal(s.canReturn(), true);
    s.click();
    assert.deepEqual(s.calls, ["invalidate-old-table", ["cart-drawer", false], "return-keeping-bill"]);
  }
  const start = src.indexOf("function returnToDineInTableBrowserKeepingBill()");
  const original = src.slice(start, src.indexOf("function applyQuickMode", start));
  assert.match(original, /rememberDineInDraft\(currentSelectedTable.id, cartRef.current\)/);
  assert.match(original, /setTableBrowserOpen\(true\)/);
  assert.doesNotMatch(original, /POST|DELETE|cancelEmptyOpenBill|cancelActiveOrder|openBillForTable/);
});

test("return is blocked for other tenants, other modes, existing browser, pending restore and busy/payment actions", () => {
  for (const overrides of [
    { pos118ManualKitchen: false }, { quickMode: "home" }, { quickMode: "delivery" },
    { showTableBrowser: true }, { orderType: "takeaway" }, { isBusy: true },
    { tableSwitching: true }, { tableMoveBusy: true }, { hasBlockingPaymentOverlay: true },
    { checkoutRequestLockRef: { current: true } }, { manualKitchenLockRef: { current: true } },
    { pendingRestoreTableId: "table-a" }, { selectedTableRef: { current: null } }
  ]) {
    const s = scenario(overrides);
    assert.equal(s.canReturn(), false, JSON.stringify(overrides));
    s.click();
    assert.deepEqual(s.calls, []);
  }
  const s = scenario({ selectedTableRef: { current: null }, activeOrder: null, cartRef: { current: [] } });
  assert.equal(s.canReturn(), true);
});

test("one button immediately follows the drawer in either header layout; other tenants keep the old button", () => {
  assert.match(button, /if \(!pos118ManualKitchen \|\| !isTableSalesMode\(quickMode\) \|\| showTableBrowser\) return null/);
  assert.match(button, /data-testid="pos118-select-table"/);
  assert.match(button, /disabled=\{!canReturnToPos118TableBrowser\(\)\}/);
  assert.match(button, /onClick=\{returnToPos118TableBrowser\}/);
  assert.match(button, /\{text.selectTable\}/);
  assert.match(src, /\{!salesTopbarCollapsed \? renderPos118TableDrawerButton\(\) : null\}\s*\{!salesTopbarCollapsed \? renderPos118SelectTableButton\(\) : null\}/);
  assert.match(src, /\{salesTopbarCollapsed \? renderPos118TableDrawerButton\(\) : null\}\s*\{salesTopbarCollapsed \? renderPos118SelectTableButton\(\) : null\}/);
  assert.match(src, /!pos118ManualKitchen && isTableSalesMode\(quickMode\) && selectedTable && !tableBrowserOpen/);
  assert.doesNotMatch(action + button, /fetch\(|POST|DELETE|openCashDrawerManually|printReceipt|cancelActiveOrder/);
});
