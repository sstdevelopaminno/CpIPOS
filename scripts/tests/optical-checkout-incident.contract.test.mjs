import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=(path)=>readFileSync(new URL("../../apps/backoffice-web/src/"+path,import.meta.url),"utf8");
test("Optical LAK catalog uses scoped bin stock, not recipe stock",()=>{
 const route=read("app/api/pos/sales/route.ts");
 const gate=route.indexOf("const opticalLak = opticalMarked.length > 0");
 const stock=route.indexOf('supabase.from("optical_stock_bins")',gate);
 assert.ok(gate>0&&stock>gate);
 assert.match(route.slice(gate,stock),/requireOpticalRetailEntitlement\(auth.tenantId!\)/);
 assert.match(route.slice(gate,stock),/getTenantPosCurrencyCode\(auth.tenantId!\) === "LAK"/);
 assert.match(route.slice(gate,stock),/const allowNegativeStock = opticalLak \? false/);
 assert.match(route.slice(stock),/\.eq\("tenant_id",auth.tenantId!\)\.eq\("branch_id",auth.branchId!\)\.in\("product_id",chunk\)/);
 assert.match(route.slice(stock),/opticalSellableStock\(bins\?\?\[\],chunk\)/);
 assert.match(route.slice(stock),/legacyRecipeIds\.has\(String\(row.id\)\)/);
 assert.match(route.slice(stock),/stock_on_hand_units: sellableStockByProduct/);
});
test("Optical payment failure never enters direct fallback",()=>{
 const service=read("lib/services/pos-sales-service.ts");
 const start=service.indexOf("export async function executeCompletePosPaymentTransaction");
 const body=service.slice(start);
 assert.match(body,/POS_FORCE_DIRECT_PAYMENT_COMPLETE && !isOptical/);
 assert.match(body,/isOptical \? "optical_complete_pos_payment_tx" : "complete_pos_payment_tx"/);
 const error=body.indexOf("if (error) {");
 assert.ok(error>0);
 const fail=body.indexOf("if (isOptical) {",error);
 const fallback=body.indexOf("return executeCompletePosPaymentDirectFallback",error);
 assert.ok(fail>error&&fallback>fail);
 assert.match(body.slice(fail,fallback),/return \{ ok: false as const, \.\.\.opticalCheckoutFailure\(error.message\) \}/);
});

test("Optical basket preflight uses exact branch and only requested items, not full catalog",()=>{
 const route=read("app/api/pos/optical/stock/availability/route.ts");
 assert.match(route,/requirePermission\(scope,"sale:create"\)/);
 assert.match(route,/requireOpticalRetailEntitlement\(tenantId\)/);
 assert.match(route,/getTenantPosCurrencyCode\(tenantId\)!=="LAK"/);
 assert.match(route,/requested.length>100/);
 assert.equal((route.match(/\.eq\("tenant_id",tenantId\)\.eq\("branch_id",branchId\)/g)||[]).length,3);
 assert.match(route,/opticalSellableStock\(bins.data\?\?\[\],ids\)/);
 assert.match(route,/!recipeIds.has\(String\(row.id\)\)/);
 const ui=read("components/pos/pos-sales-module.tsx");
 assert.match(ui,/\/api\/pos\/optical\/stock\/availability\?/);
 assert.match(ui,/fresh.branch_id!==posScope.branchId/);
 assert.match(ui,/await verifyOpticalCheckoutStock/);
 assert.match(ui,/isOpticalPaymentReviewRequired\(nextPending.last_error\)\) return/);
 assert.match(ui,/pos-optical-transfer-\$\{transferReviewOrder.order_id\}/);
 assert.match(ui,/pos-optical-cash-\$\{cashReviewOrder.order_id\}/);
});
