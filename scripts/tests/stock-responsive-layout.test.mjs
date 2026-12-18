import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const read = (path) => readFileSync(new URL("../../apps/backoffice-web/src/" + path, import.meta.url), "utf8");
const page = read("app/preview/pos/stock/page.tsx");
const table = read("components/pos-preview/stock-products-table.tsx");

test("ordinary inventory constrains intrinsic table width to its POS content pane", () => {
  assert.match(page, /pos-section-card w-full min-w-0 max-h-full self-start overflow-x-hidden overflow-y-auto/);
  assert.match(page, /grid min-w-0 grid-cols-1 gap-3 px-4/);
  assert.match(page, /id="stock-products-table-area" className="w-full min-w-0"/);
  assert.ok(page.includes("grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]"));
});

test("product and ingredient scroll regions retain full columns, keyboard access and reachable actions", () => {
  assert.match(table, /data-stock-table-scroll="ingredients"[^\n]*tabIndex=\{0\}[^\n]*w-full min-w-0 max-w-full max-h-\[45vh\] overflow-auto/);
  assert.match(table, /data-stock-table-scroll="products"[^\n]*tabIndex=\{retailWholesale\?undefined:0\}[^\n]*w-full min-w-0 max-w-full max-h-\[45vh\] overflow-auto/);
  assert.ok(table.includes('className="min-w-[1080px] w-full border-collapse"'));
  assert.ok(table.includes('className="min-w-[820px] w-full border-collapse"'));
  assert.match(table, /sticky right-0 z-20 min-w-\[132px\][^\n]*จัดการ/);
  assert.match(table, /sticky right-0 z-10 min-w-\[132px\]/);
  assert.ok(table.includes('retailWholesale?"flex items-center gap-2":"flex min-w-0 flex-wrap items-center gap-2"'));
});

test("specialist RW sizing, inventory authorization and existing row actions remain intact", () => {
  assert.ok(page.includes('rw-stock-layout flex h-full min-h-0 w-full flex-col overflow-y-auto bg-white'));
  assert.ok(page.includes('requirePosPagePermission("inventory:view")'));
  assert.ok(table.includes('max-h-[calc(100dvh-230px)] min-h-32 overflow-auto border border-slate-200'));
  assert.ok(table.includes('data-rw-stock-table={retailWholesale?"1":undefined}'));
  assert.ok(table.includes('EditProductPopupButton'));
  assert.ok(table.includes('StockRowActionIcons'));
  assert.ok(table.includes('RwProductPopup'));
});
