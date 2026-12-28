import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stockAlertLevel, confirmedStockUnits, requestedStockUnits, decodeStockConflict } from "../../apps/backoffice-web/src/lib/retail-wholesale/suphalak-stock-alert.ts";
import { isSuphalakCounterScope } from "../../apps/backoffice-web/src/lib/retail-wholesale/suphalak-counter-scope.ts";
import { submitOrderWithEffects } from "../../apps/backoffice-web/src/components/pos/services/pos-sales-service-module.ts";

test("default stock thresholds: 0 / 1 / 5 / 6 and unknown", () => {
  assert.deepEqual([0, 1, 5, 6, null].map(value => stockAlertLevel(value, null)), ["out", "low", "low", null, null]);
  assert.equal(stockAlertLevel(6, 10), "low");
  assert.equal(stockAlertLevel(3, 2), null);
  assert.equal(stockAlertLevel(-2, 5), "out");
  assert.equal(stockAlertLevel(undefined, 5), null);
});

test("aggregate repeated SKU lines, ignore other SKU, reject invalid quantity", () => {
  assert.equal(requestedStockUnits([{product_id:"fixture", quantity:1},{product_id:"fixture",quantity:2},{product_id:"other",quantity:3}], "fixture"),3);
  assert.equal(requestedStockUnits([{product_id:"fixture",quantity:0}], "fixture"),null);
  assert.equal(requestedStockUnits([], "fixture"),null);
});

test("stock changed during checkout: use confirmed current units, unknown stays unknown", () => {
  assert.equal(confirmedStockUnits(6,1),6);
  assert.equal(confirmedStockUnits("1",1),1);
  assert.equal(confirmedStockUnits(0,1),0);
  assert.equal(confirmedStockUnits(null,1),null);
  assert.equal(confirmedStockUnits(1,0),null);
  assert.equal(confirmedStockUnits(5,2),2);
  assert.equal(decodeStockConflict([{productId:"fixture",productName:"Fixture sugar",barcode:"fixture",requested:2,available:null}])[0].available,null);
  assert.deepEqual(decodeStockConflict(undefined),[]);
});

test("only exact tenant/001 scope, never branch 002 or other tenants", () => {
  const tenant="5abc8248-7218-43fa-8e93-a3c64b74b81e";
  const branch="deb0edfd-28eb-4e4f-ac2b-b31521818f71";
  assert.equal(isSuphalakCounterScope(tenant,branch),true);
  assert.equal(isSuphalakCounterScope(tenant,"fixture-other-branch"),false);
  assert.equal(isSuphalakCounterScope("fixture-other-tenant",branch),false);
  assert.equal(isSuphalakCounterScope(null,null),false);
});

test("HTTP 409 stock failure propagates structured readback without applying any order/cart effect", async () => {
  const effectCalls=[];
  const effect=()=>effectCalls.push("unexpected");
  const line={productId:"fixture",productName:"Fixture sugar",barcode:"fixture",requested:2,available:1};
  const payload={idempotencyKey:"fixture-only",payload:{shift_id:"fixture-shift",order_type:"takeaway",channel:"walk_home",app_total_amount:40,items:[{product_id:"fixture",quantity:1,unit_price:20},{product_id:"fixture",quantity:1,unit_price:20}]}};
  const snapshot=JSON.stringify(payload);
  await assert.rejects(submitOrderWithEffects({
    payload,applyUiResult:true,fetchJsonWithTimeout:async()=>({response:new Response(null,{status:409}),body:{error:{code:"insufficient_stock",message:"Insufficient stock.",stock_alert:[line]}}}),
    text:{orderUpdated:"updated",orderCreated:"created"},setIsOnline:effect,dequeuePendingSubmit:effect,setActiveOrder:effect,setCart:effect,setCartDrawerOpen:effect,refreshTables:effect,pushSubmitMessage:effect
  }), error => error.insufficientStock === true && decodeStockConflict(error.stockAlert)[0].available === 1);
  assert.deepEqual(effectCalls,[]);
  assert.equal(JSON.stringify(payload),snapshot);
});

test("generic non-stock conflict preserves original error path", async () => {
  const noop=()=>{};
  await assert.rejects(submitOrderWithEffects({
    payload:{idempotencyKey:"fixture",payload:{shift_id:"fixture",order_type:"takeaway",channel:"walk_home",app_total_amount:20,items:[{product_id:"fixture",quantity:1,unit_price:20}]}},
    applyUiResult:true,fetchJsonWithTimeout:async()=>({response:new Response(null,{status:409}),body:{error:{code:"shift_not_open",message:"Shift not open."}}}),
    text:{orderUpdated:"updated",orderCreated:"created"},setIsOnline:noop,dequeuePendingSubmit:noop,setActiveOrder:noop,setCart:noop,setCartDrawerOpen:noop,refreshTables:noop,pushSubmitMessage:noop
  }), error => !error.insufficientStock && error.message.includes("shift_not_open"));
});

test("pilot UI gate, persistent dialog and backend authenticated scope are present", () => {
  const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
  const sales=read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  const route=read("apps/backoffice-web/src/app/api/pos/sales/route.ts");
  assert.match(sales,/stockAlertPilot = retailWholesale && !opticalRetailActive && startupRetailKind === "general_sale"/);
  assert.match(sales,/if \(showPilotCheckoutStockConflict\(submitError\)\) return;/);
  assert.match(sales,/data-testid="suphalak-checkout-stock-conflict"/);
  assert.match(sales,/checkoutLines !== undefined \? localSaleLabel\("กลับแก้รายการ"/);
  assert.match(route,/scope\.session;\s*if \(!isSuphalakCounterScope\(tenant_id, branch_id\)\) return false;/);
  assert.match(route,/getCustomPosStockUiMode\(tenant_id\) === "retail_wholesale"/);
  assert.match(route,/result\.status === 409 && result\.code === "insufficient_stock" && captureStockConflict/);
});

test("actual cashier conflict handler keeps bill and shows persistent notice even when readback is unavailable", () => {
  const source=readFileSync(new URL("../../apps/backoffice-web/src/components/pos/pos-sales-module.tsx", import.meta.url), "utf8");
  const start=source.indexOf("  function showPilotCheckoutStockConflict(");
  const end=source.indexOf("  async function handleCheckout()", start);
  const body=source.slice(start,end).replace("error: unknown): boolean", "error)").replaceAll("known.get(product.id)!", "known.get(product.id)");
  const construct=new Function("stockAlertPilot","decodeStockConflict","setOutOfStockNotice","localSaleLabel","setTakeawayCreatingPreview","setProducts",body+"; return showPilotCheckoutStockConflict;");
  const notices=[], previews=[], products=[{id:"fixture",stock_on_hand_units:6}];
  const bill=[{product_id:"fixture",quantity:2},{product_id:"other",quantity:1}];
  const snapshot=JSON.stringify(bill);
  const fn=construct(true,decodeStockConflict,notice=>notices.push(notice),th=>th,preview=>previews.push(preview),update=>products.splice(0,products.length,...update(products)));
  assert.equal(fn(Object.assign(new Error("409"),{insufficientStock:true,stockAlert:[{productId:"fixture",productName:"Fixture",barcode:"fixture",requested:2,available:1}]})),true);
  assert.equal(products[0].stock_on_hand_units,1);
  assert.equal(notices[0].checkoutLines[0].requested,2);
  assert.equal(fn(Object.assign(new Error("409"),{insufficientStock:true})),true);
  assert.deepEqual(notices[1].checkoutLines,[]);
  assert.equal(JSON.stringify(bill),snapshot);
  assert.deepEqual(previews,[null,null]);
  const excluded=construct(false,decodeStockConflict,()=>{throw new Error("cross-scope");},th=>th,()=>{},()=>{});
  assert.equal(excluded(Object.assign(new Error("409"),{insufficientStock:true,stockAlert:[]})),false);
});
