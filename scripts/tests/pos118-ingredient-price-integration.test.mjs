import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const source = path => readFileSync(new URL("../../"+path, import.meta.url), "utf8");
const lib = "apps/backoffice-web/src/lib/pos118/";
const api = source("apps/backoffice-web/src/app/api/pos/pos118-ingredient-prices/route.ts");
const guard = source(lib+"ingredient-price-server.ts");
const adapter = source(lib+"ingredient-price-client.ts");
const page = source("apps/backoffice-web/src/app/preview/pos/stock/page.tsx");
const table = source("apps/backoffice-web/src/components/pos-preview/stock-products-table.tsx");
test("editor activation is default off and restricted to owner/manager exact selected branch and device", () => {
  assert.match(guard,/POS118_INGREDIENT_PRICE_EDITOR_ENABLED !== "true"/);
  for (const key of ["tenant_id","branch_id","device_id","device_code"]) assert.ok(guard.includes("s."+key+" !== target."+key));
  assert.match(guard,/selectedBranchId !== target.branch_id/);
  assert.match(guard,/!\["owner", "manager"\]\.includes\(s.role\)/);
  assert.match(guard,/requireTenantFeature/);
  assert.match(page,/pos118IngredientPricing=\{canManageCatalog && !retailWholesale && await isPos118IngredientEditorEnabled\(scope, selectedBranchId\)/);
  assert.match(table,/pos118IngredientPricing = false/);
  assert.match(table,/pos118IngredientPricing \? <Pos118IngredientPriceEditor/);
});
test("API uses cookie-verified session id, scoped RPC, integer price and same-origin write", () => {
  assert.match(api,/const scope = await requirePosSession\(\)/);
  assert.match(api,/p_session_id: scope.session.id/);
  assert.match(api,/rpc\("pos118_ingredient_price_manage_v1"/);
  assert.match(api,/isPos118ConfiguredPrice\(body.price_satang\)/);
  assert.match(api,/req.headers.get\("origin"\) !== new URL\(req.url\).origin/);
  assert.match(api,/result.data.length !== 1/);
  assert.match(api,/private, no-store/);
  assert.doesNotMatch(api,/\.from\(/);
  assert.doesNotMatch(api,/body\.(?:tenant_id|branch_id|device_id|session_id|role)/);
});
test("adapter has only relative single ingredient calls, no cached data and no replay", () => {
  assert.match(adapter,/credentials: "same-origin", cache: "no-store"/);
  assert.match(adapter,/encodeURIComponent\(id\)/);
  assert.match(adapter,/JSON.stringify\(\{ id, price_satang: priceSatang \}\)/);
  assert.match(adapter,/readPos118PriceResult\(payload.data.price_satang\)/);
  assert.doesNotMatch(adapter,/setInterval|while\s*\(|\.rpc\(/);
});
