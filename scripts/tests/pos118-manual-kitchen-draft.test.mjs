import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {runInNewContext} from "node:vm";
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
  assert.match(source, /if \(manual\) \{\s*if \(!pos118ManualKitchen\) return null;\s*\} else \{\s*if \(restaurantQrKitchenHardeningActive\) return null;\s*if \(suppressCashierAutoSend\) return null;/);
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
  assert.match(runner, /if \(manual\) \{\s*if \(job.table.active_session_id\) \{\s*manualKitchenCommittedRef.current.set\([^]*?wakeNativePrintAgent\(\)/);
  assert.doesNotMatch(confirm, /\/api\/pos\/payments|\/reprint/);
});
test("unconfirmed cart does not silently submit or charge via checkout; unchanged bill preserves checkout route", () => {
  const checkout = section("async function handleCheckout()", "payload = buildCheckoutSubmitPayload");
  assert.match(checkout, /if \(pos118ManualKitchen && orderType === "dine_in" && hasUnconfirmedPos118KitchenCart\(\)\)/);
  assert.match(checkout, /กรุณากดยืนยันเข้าครัวก่อนชำระเงิน/);
  assert.match(checkout, /const latestTaxSettings = await refreshTaxSettings\(\);/);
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

// Isolated execution of the actual cashier functions; no network or real POS
// credentials. The React setter mocks deliberately delay rendering after a response.
const cashierCode = stripTypeScriptTypes([
  section("function buildCartSignature(", "function buildCartMergeKey("),
  section("function commitDineInCashierMutation(", "function rememberDineInDraft("),
  section("function hasUnconfirmedPos118KitchenCart(", "function showDineInKitchenSendingNotice("),
  section("function scheduleDineInKitchenAutoSend(", "  useEffect(() => {\n    if (!suppressCashierAutoSend)")
].join("\n"));
function cashierFixture(overrides = {}) {
  const table = {id:"fixture-table", table_code:"15", active_session_id:"session-1"};
  const items = [{product_id:"fixture-product", quantity:1, price:40, name:"Fixture"}];
  const ref = current => ({current});
  const calls = [], messages = [], drafts = [], kitchenObservations = [], sendingNotices = [];
  let pending;
  let renderedOrder = null, renderedSignature = null, wakes = 0, timers = 0;
  const ctx = {
    Error, pos118ManualKitchen:true, pos118ExactFoodScope:true, pos118DirectFoodPrint:false, suppressCashierAutoSend:true, restaurantQrKitchenHardeningActive:false,
    orderType:"dine_in", selectedTable:table, selectedTableRef:ref(table), activeOrder:null,
    cart:items, cartRef:ref(items), shift:{id:"fixture-shift",status:"open"}, isOnline:true,
    deviceSalesBlocked:false, isBusy:false, hasBlockingPaymentOverlay:false, showTableBrowser:false,
    subtotal:40,summaryDiscount:0,taxBaseTotal:40,taxSettings:{},selectedMember:null,
    lastCommittedCartSignature:null,
    dineInCommittedMutationVersionRef:ref({}),dineInCashierMutationVersionRef:ref({}),
    committedDineInCartByTableIdRef:ref({}),manualKitchenCommittedRef:ref(new Map()),manualKitchenPendingCreateRef:ref(new Map()),
    suppressCashierAutoSendRef:ref(true),manualKitchenLockRef:ref(false),checkoutRequestLockRef:ref(false),
    dineInAutoSendJobsRef:ref(new Map()),dineInAutoSendInFlightRef:ref(new Set()),dineInAutoSendTimersRef:ref(new Map()),
    dineInMutationNamespaceRef:ref(null),crypto:{randomUUID:()=> "fixture-namespace"},
    setManualKitchenSubmitting:()=>{},showDineInKitchenSendingNotice:job=>sendingNotices.push(job),
    pushSubmitMessage:m=>messages.push(m),localSaleLabel:(_th,en)=>en,localizeApiMessage:s=>s,
    hasCoreWindowsPrintAcceleration:()=>false,hasLocalWindowsPrintBridge:()=>false,
    DINE_IN_KITCHEN_AUTO_SEND_DELAY_MS:400,window:{setTimeout:()=>++timers,clearTimeout:()=>{}},
    refreshTaxSettings:()=>{throw new Error("unexpected serial tax read");},
    calculateClientTaxBreakdown:base=>({tax_total:0,grand_total:base,lines:[]}),
    buildCheckoutSubmitPayload:args=>({idempotencyKey:args.idempotencyKey,payload:{order_id:args.activeOrder?.id,items:args.cart}}),
    submitOrder:(payload,opts)=>{
      calls.push({payload,opts});
      return new Promise((resolve,reject)=>{pending={resolve,reject};});
    },
    setActiveOrder:order=>{renderedOrder=order;},
    setLastCommittedCartSignature:signature=>{renderedSignature=signature;},
    rememberDineInDraft:(_tid,cart)=>drafts.push(cart.map(item=>({...item}))),
    fetchPosTables:async()=>{},wakeNativePrintAgent:()=>{wakes++;},
    pos118KitchenPrint:{begin:(orderId,orderNo)=>kitchenObservations.push({orderId,orderNo})},
    fetch:()=>{throw new Error("network is not available to this fixture");},
    ...overrides
  };
  runInNewContext(cashierCode,ctx,{timeout:1000});
  return {ctx,calls,messages,drafts,kitchenObservations,sendingNotices,get wakes(){return wakes;},get timers(){return timers;},
    settle:order=>pending.resolve(order),reject:(message="fixture timeout")=>pending.reject(new Error(message)),
    render:()=>{ctx.activeOrder=renderedOrder;ctx.lastCommittedCartSignature=renderedSignature;}};
}
const queued = {id:"fixture-order",order_no:"FIX-118",status:"queued",table_id:"fixture-table"};
test("direct food printing keeps single commits, native wake and print observation without kitchen popup",async()=>{
  const f=cashierFixture({pos118DirectFoodPrint:true});
  assert.equal(f.ctx.buildDineInAutoSendJob(),null);
  const first=f.ctx.confirmPos118Kitchen();
  await f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,1); assert.equal(f.sendingNotices.length,0);
  f.settle(queued); await first; f.render();
  assert.equal(f.ctx.hasUnconfirmedPos118KitchenCart(),false);
  assert.equal(f.wakes,1);
  assert.deepEqual(f.kitchenObservations,[{orderId:queued.id,orderNo:queued.order_no}]);
  assert.ok(f.messages.some(m=>m.includes("Items saved. Check the food slip")));
  await f.ctx.confirmPos118Kitchen(); assert.equal(f.calls.length,1);
  const next=[...f.ctx.cart,{product_id:"next-food",quantity:1,price:20,name:"New item"}];
  f.ctx.cart=next; f.ctx.cartRef.current=next; f.ctx.dineInCashierMutationVersionRef.current["fixture-table"]=2;
  const second=f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls[1].payload.payload.order_id,queued.id);
  assert.notEqual(f.calls[0].payload.idempotencyKey,f.calls[1].payload.idempotencyKey);
  f.settle(queued); await second; f.render();
  assert.equal(f.sendingNotices.length,0); assert.equal(f.wakes,2);
  assert.equal(f.ctx.hasUnconfirmedPos118KitchenCart(),false);
});
test("restored table 15 cart: no automatic send, explicit confirm submits exactly once even before next render",async()=>{
  const f=cashierFixture();
  assert.equal(f.ctx.buildDineInAutoSendJob(),null);
  assert.equal(f.calls.length,0);
  const first=f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,1);
  assert.match(f.calls[0].payload.idempotencyKey,/fixture-namespace-1$/);
  await f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,1);
  f.settle(queued);
  await first;
  // The old React activeOrder and signature are still visible here.
  assert.equal(f.ctx.activeOrder,null);
  await f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,1);
  f.render();
  assert.equal(f.ctx.hasUnconfirmedPos118KitchenCart(),false);
  await f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,1);
  assert.equal(f.wakes,1);
  assert.deepEqual(f.kitchenObservations,[{orderId:queued.id,orderNo:queued.order_no}]);
});
test("edit during manual send stays an unsent draft; next explicit round uses the confirmed order",async()=>{
  const f=cashierFixture();
  const first=f.ctx.confirmPos118Kitchen();
  const added=[...f.ctx.cart,{product_id:"new-product",quantity:1,price:20,name:"Fixture 2"}];
  f.ctx.cart=added;f.ctx.cartRef.current=added;
  f.ctx.dineInCashierMutationVersionRef.current["fixture-table"]=2;
  f.settle(queued);await first;
  await f.ctx.confirmPos118Kitchen(); // stale render cannot create a second order
  assert.equal(f.calls.length,1);
  assert.equal(f.drafts.at(-1).length,2);
  f.render();
  assert.equal(f.ctx.hasUnconfirmedPos118KitchenCart(),true);
  assert.equal(f.ctx.buildDineInAutoSendJob(),null);
  assert.equal(f.timers,0);
  const second=f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[1].payload.payload.order_id,"fixture-order");
  assert.match(f.calls[1].payload.idempotencyKey,/fixture-namespace-2$/);
  f.settle(queued);await second;f.render();
  assert.equal(f.ctx.hasUnconfirmedPos118KitchenCart(),false);
});
test("ambiguous response is not automatically replayed; same-session explicit retry reuses create key",async()=>{
  const f=cashierFixture();
  const first=f.ctx.confirmPos118Kitchen();
  f.reject();await first;
  assert.equal(f.calls.length,1);assert.equal(f.wakes,0);assert.equal(f.timers,0);
  assert.equal(f.kitchenObservations.length,0);
  assert.ok(f.messages.some(m=>m.includes("Check the bill and kitchen ticket before retrying")));
  const retry=f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[0].payload.idempotencyKey,f.calls[1].payload.idempotencyKey);
  f.settle(queued);await retry;f.render();
});
test("other device keeps the existing policy gate; exact manual action and offline mode fail closed",async()=>{
  const f=cashierFixture({pos118ManualKitchen:false,suppressCashierAutoSend:false,
    suppressCashierAutoSendRef:{current:false},restaurantQrKitchenHardeningActive:false,
    dineInCashierMutationVersionRef:{current:{"fixture-table":1}}});
  await f.ctx.confirmPos118Kitchen();assert.equal(f.calls.length,0);
  assert.equal(f.kitchenObservations.length,0);
  assert.ok(f.ctx.buildDineInAutoSendJob());
  f.ctx.restaurantQrKitchenHardeningActive=true;
  assert.equal(f.ctx.buildDineInAutoSendJob(),null);
  const offline=cashierFixture({isOnline:false});
  await offline.ctx.confirmPos118Kitchen();assert.equal(offline.calls.length,0);
});

test("timeout followed by cart edit: recover the exact previous payload and only then explicitly submit changed items",async()=>{
  const f=cashierFixture();
  const first=f.ctx.confirmPos118Kitchen();
  f.reject();await first;
  const original=f.calls[0].payload;
  const added=[...f.ctx.cart,{product_id:"new-product",quantity:1,price:20,name:"Fixture 2"}];
  f.ctx.cart=added;f.ctx.cartRef.current=added;
  f.ctx.dineInCashierMutationVersionRef.current["fixture-table"]=2;
  f.ctx.subtotal=60;f.ctx.taxBaseTotal=60;
  assert.equal(f.ctx.hasUnconfirmedPos118KitchenCart(),true);
  const recover=f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[1].payload,original);
  assert.equal(f.calls[1].payload.payload.items.length,1);
  f.settle(queued);await recover;f.render();
  assert.equal(f.drafts.at(-1).length,2);
  assert.equal(f.calls.length,2);assert.equal(f.timers,0);
  const second=f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,3);
  assert.equal(f.calls[2].payload.payload.order_id,"fixture-order");
  assert.equal(f.calls[2].payload.payload.items.length,2);
  f.settle(queued);await second;f.render();
  assert.equal(f.ctx.hasUnconfirmedPos118KitchenCart(),false);
});
test("definite first catalog rejection permits correction; unresolved request never carries over to another shift",async()=>{
  const f=cashierFixture();
  const first=f.ctx.confirmPos118Kitchen();
  f.reject("pos_order_tx_failed: HTTP 500: POS order transaction failed: UNTRUSTED_UNIT_PRICE:fixture-product");await first;
  assert.equal(f.ctx.manualKitchenPendingCreateRef.current.size,0);
  f.ctx.dineInCashierMutationVersionRef.current["fixture-table"]=2;
  const retry=f.ctx.confirmPos118Kitchen();assert.notEqual(f.calls[0].payload.idempotencyKey,f.calls[1].payload.idempotencyKey);
  f.reject();await retry;
  f.ctx.shift={id:"new-shift",status:"open"};
  await f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,2);
});

test("first explicit validation rejection releases the snapshot; a rejection after timeout does not",async()=>{
  for(const error of [
    "product_not_found: HTTP 422: One or more products are invalid.",
    "invalid_quantity: HTTP 422: Order item quantity must be greater than zero.",
    "table_not_available: HTTP 409: Selected table is not available.",
    "order_queue_overloaded: HTTP 429: Queue overloaded."
  ]){
    const f=cashierFixture();
    const first=f.ctx.confirmPos118Kitchen();f.reject(error);await first;
    assert.equal(f.ctx.manualKitchenPendingCreateRef.current.size,0,error);
    f.ctx.dineInCashierMutationVersionRef.current["fixture-table"]=2;
    const correction=f.ctx.confirmPos118Kitchen();
    assert.notEqual(f.calls[0].payload.idempotencyKey,f.calls[1].payload.idempotencyKey);
    f.settle(queued);await correction;
  }
  const f=cashierFixture();
  const first=f.ctx.confirmPos118Kitchen();f.reject();await first;
  const recovery=f.ctx.confirmPos118Kitchen();
  f.reject("product_not_found: HTTP 422: One or more products are invalid.");await recovery;
  assert.equal(f.ctx.manualKitchenPendingCreateRef.current.size,1);
  assert.equal(f.calls[0].payload,f.calls[1].payload);
});

test("paid table opened again in the same running POS must use a different kitchen create key",async()=>{
  const f=cashierFixture();
  const first=f.ctx.confirmPos118Kitchen();
  const previousKey=f.calls[0].payload.idempotencyKey;
  f.settle(queued);await first;f.render();
  assert.equal(f.ctx.hasUnconfirmedPos118KitchenCart(),false);
  // Mirrors finishPos118PaidTable: table-specific versions and committed cart
  // are cleared after payment; the running POS mutation namespace is retained.
  delete f.ctx.committedDineInCartByTableIdRef.current["fixture-table"];
  delete f.ctx.dineInCashierMutationVersionRef.current["fixture-table"];
  delete f.ctx.dineInCommittedMutationVersionRef.current["fixture-table"];
  f.ctx.manualKitchenCommittedRef.current.delete("fixture-table");
  f.ctx.activeOrder=null;f.ctx.lastCommittedCartSignature=null;
  const nextTable={...f.ctx.selectedTable,active_session_id:"session-2"};
  f.ctx.selectedTable=nextTable;f.ctx.selectedTableRef.current=nextTable;
  const newCart=[{product_id:"fixture-product",quantity:2,price:60,name:"Fixture"}];
  f.ctx.cart=newCart;f.ctx.cartRef.current=newCart;f.ctx.subtotal=120;f.ctx.taxBaseTotal=120;
  const second=f.ctx.confirmPos118Kitchen();
  assert.equal(f.calls.length,2);
  const nextKey=f.calls[1].payload.idempotencyKey;
  // An idempotent API replays the prior completed bill if this key collides.
  const different=nextKey!==previousKey;
  f.settle(different?{...queued,id:"fixture-order-2",order_no:"FIX-119"}:{...queued,status:"completed"});
  await second;f.render();
  assert.notEqual(nextKey,previousKey,"new table session must never replay the paid bill");
  assert.equal(f.ctx.activeOrder.id,"fixture-order-2");
  assert.equal(f.ctx.hasUnconfirmedPos118KitchenCart(),false);
  assert.equal(f.ctx.manualKitchenPendingCreateRef.current.size,0);
});

test("automatic kitchen flow on another device preserves its existing request key",async()=>{
  const f=cashierFixture({pos118ManualKitchen:false,suppressCashierAutoSend:false,
    suppressCashierAutoSendRef:{current:false},restaurantQrKitchenHardeningActive:false,
    dineInCashierMutationVersionRef:{current:{"fixture-table":1}},
    refreshTaxSettings:async()=>({})});
  const submit=f.ctx.autoSendDineInKitchenOrder();
  // The legacy automatic path awaits tax settings before submitting.
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].payload.idempotencyKey,"pos-dine-cashier-fixture-table-fixture-namespace-1");
  f.settle(queued);await submit;
  assert.equal(f.kitchenObservations.length,0);
});
