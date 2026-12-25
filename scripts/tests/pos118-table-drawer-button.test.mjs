import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../apps/backoffice-web/src/components/pos/pos-sales-module.tsx", import.meta.url), "utf8");
const start = src.indexOf("function renderPos118TableDrawerButton()");
const end = src.indexOf('return (\n    <section className="posui-page"',start);
assert.ok(start >= 0 && end > start);
const button = src.slice(start,end);

test("existing exact POS-118 restaurant scope is required; no expansion to another shop", () => {
  assert.match(src,/const pos118ManualKitchen = !retailWholesale && isPos118PrintScope\(/);
  assert.match(button,/if \(!pos118ManualKitchen \|\| !isTableSalesMode\(quickMode\)\) return null/);
  assert.doesNotMatch(button,/selectedTable.*&&|!tableBrowserOpen/);
});
test("one table drawer button remains available when header is expanded or collapsed", () => {
  assert.match(src,/\{text.selectTable\}[\s\S]{0,130}\{!salesTopbarCollapsed \? renderPos118TableDrawerButton\(\) : null\}/);
  assert.match(src,/\{salesTopbarCollapsed \? renderPos118TableDrawerButton\(\) : null\}/);
  assert.match(button,/data-testid="pos118-table-open-drawer"/);
  assert.match(button,/localSaleLabel\("เปิดลิ้นชัก", "Open drawer"\)/);
});
test("uses existing authenticated drawer handler with busy, cooldown, readiness, and queued-command guards", () => {
  assert.match(button,/onClick=\{\(\) => void openCashDrawerManually\(\)\}/);
  assert.match(button,/const pending = cashDrawerOpening \|\| \(pos118CheckoutPrintEnabled && cashDrawerModal.command === "queued"\)/);
  assert.match(button,/disabled=\{!cashDrawerReady \|\| isBusy \|\| tableSwitching \|\| hasBlockingPaymentOverlay \|\| pending \|\| cashDrawerCoolingDown\}/);
  assert.doesNotMatch(button,/fetch\(|POST|wakeNativePrintAgent|localBridge|printReceipt/);
});
