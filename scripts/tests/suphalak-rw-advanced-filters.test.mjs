import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { activeRwFilterCount, EMPTY_RW_FILTERS, matchesRwAdvancedFilters, normalizeVerifiedRwStockQuantity } from "../../apps/backoffice-web/src/lib/retail-wholesale/stock-advanced-filters.ts";
import { containsThaiProductText, isSuphalakCounterScope } from "../../apps/backoffice-web/src/lib/retail-wholesale/suphalak-counter-scope.ts";
const f = (patch) => ({...EMPTY_RW_FILTERS, ...patch});
const row = {sku:"0012345", category:"เครื่องปรุง", price:50, rw_reference_cost:0, rw_cost:30, rw_online_price:null, rw_wholesale_price:45, special_price:0, stock_on_hand_units:0, created_at:"2026-12-19T17:15:00Z", updated_at:"2026-12-20T17:00:00Z"};
test("rollout requires exact verified tenant and branch, not UUID suffix or broad RW entitlement", () => {
  const tenant="5abc8248-7218-43fa-8e93-a3c64b74b81e", branch="deb0edfd-28eb-4e4f-ac2b-b31521818f71";
  assert.equal(isSuphalakCounterScope(tenant,branch),true);
  assert.equal(isSuphalakCounterScope("other",branch),false);
  assert.equal(isSuphalakCounterScope(tenant,"other"),false);
  assert.equal(isSuphalakCounterScope(undefined,undefined),false);
});
test("Thai text detection preserves barcode digits and finds Thai words", () => {
  assert.equal(containsThaiProductText("น้ำปลา"),true);
  assert.equal(containsThaiProductText("ABC-001"),false);
  assert.equal(containsThaiProductText("๑๒๓"),false);
});
test("prices distinguish positive values and missing or zero, combining filters", () => {
  assert.equal(matchesRwAdvancedFilters(row, f({barcode:"001",cost:"missing",wholesale:"present",online:"missing",special:"missing"}),true),true);
  assert.equal(matchesRwAdvancedFilters(row, f({cost:"present"}),true),false);
  assert.equal(matchesRwAdvancedFilters({...row,rw_reference_cost:null}, f({cost:"present"}),true),true);
  assert.equal(matchesRwAdvancedFilters(row, f({cost:"present"}),false),true);
  assert.equal(matchesRwAdvancedFilters(row, f({retail:"missing"}),true),false);
  assert.equal(matchesRwAdvancedFilters(row, f({category:"missing"}),true),false);
  assert.equal(matchesRwAdvancedFilters({...row,category:null},f({category:"missing"}),true),true);
  assert.equal(matchesRwAdvancedFilters(row,f({barcode:"009"}),true),false);
});
test("zero, missing, negative and low stock remain different", () => {
  assert.equal(matchesRwAdvancedFilters(row,f({stock:"zero"}),true),true);
  assert.equal(matchesRwAdvancedFilters(row,f({stock:"unknown"}),true),false);
  assert.equal(matchesRwAdvancedFilters({...row,stock_on_hand_units:null},f({stock:"unknown"}),true),true);
  assert.equal(matchesRwAdvancedFilters({...row,stock_on_hand_units:-1},f({stock:"negative"}),true),true);
  assert.equal(matchesRwAdvancedFilters({...row,stock_on_hand_units:29},f({stock:"low"}),true),true);
  assert.equal(matchesRwAdvancedFilters({...row,stock_on_hand_units:30},f({stock:"low"}),true),false);
});
test("Bangkok calendar dates are inclusive and use the chosen timestamp", () => {
  assert.equal(matchesRwAdvancedFilters(row,f({dateField:"created_at",from:"2026-12-20",to:"2026-12-20"}),true),true);
  assert.equal(matchesRwAdvancedFilters(row,f({from:"2026-12-20",to:"2026-12-20"}),true),false);
  assert.equal(matchesRwAdvancedFilters(row,f({from:"2026-12-21",to:"2026-12-21"}),true),true);
  assert.equal(matchesRwAdvancedFilters(row,f({from:"2026-12-21",to:"2026-12-20"}),true),false);
  assert.equal(activeRwFilterCount(f({from:"2026-12-21",to:"2026-12-21",stock:"zero"})),2);
});
test("integration preserves authoritative feature grant, Windows mapping, page reset and edit workflow", () => {
  const scanner=readFileSync("apps/backoffice-web/src/components/pos/pos-general-sale-table-controller.tsx","utf8");
  const stock=readFileSync("apps/backoffice-web/src/components/pos-preview/stock-products-table.tsx","utf8");
  const page=readFileSync("apps/backoffice-web/src/app/preview/pos/stock/page.tsx","utf8");
  assert.match(scanner,/retailWholesale && isSuphalakCounterScope\(body.data.tenant_id, body.data.branch_id\)/);
  assert.match(scanner,/!rwWindowsScannerMode\(\) && containsThaiProductText\(event.key\)/);
  assert.match(scanner,/setNameMode\(true, true\)/);
  assert.match(scanner,/asciiKeyFromScannerCode\(event.code, event.key, event.shiftKey\)/);
  assert.match(scanner,/expectedProductId && product.id !== expectedProductId/);
  assert.match(stock,/matchesRwAdvancedFilters\(item, rwAdvanced, canManageCatalog\)/);
  assert.match(stock,/setRwAdvanced\(next\); setCurrentPage\(1\); setSelectedProductIds\(\[\]\)/);
  assert.match(stock,/<RwProductPopup stockAdjustmentEnabled=/);
  assert.match(page,/rwAdvancedFiltersEnabled=\{retailWholesale && isSuphalakCounterScope\(scope.session.tenant_id, scope.session.branch_id\) && selectedBranchId === scope.session.branch_id\}/);
});

test("verified signed quantity reaches the negative filter only in the opted-in scope", () => {
  for (const raw of [-4, "-4", "-4.000"]) {
    const qty = normalizeVerifiedRwStockQuantity(raw, true);
    assert.equal(qty, -4);
    assert.equal(matchesRwAdvancedFilters({...row,stock_on_hand_units:qty}, f({stock:"negative"}), true), true);
    assert.equal(matchesRwAdvancedFilters({...row,stock_on_hand_units:qty}, f({stock:"unknown"}), true), false);
    assert.equal(normalizeVerifiedRwStockQuantity(raw, false), null);
  }
  for (const raw of [null, undefined, "", " ", true, NaN, Infinity, 1.5]) assert.equal(normalizeVerifiedRwStockQuantity(raw,true),null);
  assert.equal(normalizeVerifiedRwStockQuantity(0,true),0);
  assert.equal(normalizeVerifiedRwStockQuantity("100.00",false),100);
  const page=readFileSync("apps/backoffice-web/src/app/preview/pos/stock/page.tsx","utf8");
  assert.match(page,/const allowSignedStock = isSuphalakCounterScope\(scope.session.tenant_id, scope.session.branch_id\) && selectedBranchId === scope.session.branch_id/);
  assert.match(page,/normalizeVerifiedRwStockQuantity\(i\?\.quantity_on_hand, allowSignedStock\)/);
  assert.match(page,/recipeStockByProduct.set\(p.id,quantity\)/);
});
