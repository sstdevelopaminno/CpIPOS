import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { getCheckoutBlockingReason, shouldSkipDineInSubmit, buildCheckoutSubmitPayload, buildReviewOrder } from "../../apps/backoffice-web/src/components/pos/features/checkout-flow.ts";
import { stockAlertLevel, confirmedStockUnits, requestedStockUnits, decodeStockConflict, boundedStockConflictReadback, stockConflictBlocksSale, matchesPilotCheckoutPayload } from "../../apps/backoffice-web/src/lib/retail-wholesale/suphalak-stock-alert.ts";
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
  assert.match(sales,/if \(showPilotCheckoutStockConflict\(submitError\)\) \{/);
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
  const construct=new Function("stockAlertPilot","allowNegativeStock","stockConflictBlocksSale","decodeStockConflict","setOutOfStockNotice","localSaleLabel","setTakeawayCreatingPreview","setProducts",body+"; return showPilotCheckoutStockConflict;");
  const notices=[], previews=[], products=[{id:"fixture",stock_on_hand_units:6}];
  const bill=[{product_id:"fixture",quantity:2},{product_id:"other",quantity:1}];
  const snapshot=JSON.stringify(bill);
  const fn=construct(true,false,stockConflictBlocksSale,decodeStockConflict,notice=>notices.push(notice),th=>th,preview=>previews.push(preview),update=>products.splice(0,products.length,...update(products)));
  assert.equal(fn(Object.assign(new Error("409"),{insufficientStock:true,stockAlert:[{productId:"fixture",productName:"Fixture",barcode:"fixture",requested:2,available:1}]})),true);
  assert.equal(products[0].stock_on_hand_units,1);
  assert.equal(notices[0].checkoutLines[0].requested,2);
  assert.equal(fn(Object.assign(new Error("409"),{insufficientStock:true})),true);
  assert.deepEqual(notices[1].checkoutLines,[]);
  assert.equal(JSON.stringify(bill),snapshot);
  assert.deepEqual(previews,[null,null]);
  const excluded=construct(false,false,stockConflictBlocksSale,decodeStockConflict,()=>{throw new Error("cross-scope");},th=>th,()=>{},()=>{});
  assert.equal(excluded(Object.assign(new Error("409"),{insufficientStock:true,stockAlert:[]})),false);
});


test("optional authorization timeout returns original generic 409 and does not start readback", async () => {
  let called = 0;
  const result = await boundedStockConflictReadback({requestStartedAt:Date.now(), maxExtraMs:15,
    authorize:()=>new Promise(()=>{}), readback:async()=>{called++;return [];}});
  assert.equal(result,null); assert.equal(called,0);
  assert.equal(await boundedStockConflictReadback({requestStartedAt:Date.now(),authorize:async()=>false,readback:async()=>{called++;return [];}}),null);
  assert.equal(await boundedStockConflictReadback({requestStartedAt:Date.now()-15000,authorize:async()=>{called++;return true;},readback:async()=>[]}),null);
  assert.equal(called,0);
});

test("readback timeout shares the auth budget, aborts optional stock reads and returns unknown", async () => {
  let signal;
  const result = await boundedStockConflictReadback({requestStartedAt:Date.now(),maxExtraMs:30,
    authorize:async()=>true,readback:s=>{signal=s;return new Promise(()=>{});}});
  assert.deepEqual(result,[]); assert.equal(signal.aborted,true);
  assert.deepEqual(await boundedStockConflictReadback({requestStartedAt:Date.now(),authorize:async()=>true,readback:async()=>{throw Error("read error");}}),[]);
  const expected=[{productId:"fixture",productName:"Fixture",barcode:null,requested:2,available:1}];
  assert.deepEqual(await boundedStockConflictReadback({requestStartedAt:Date.now(),authorize:async()=>true,readback:async()=>expected}),expected);
});

test("confirmed out-of-stock display respects existing negative-stock policy, not a bypass", () => {
  assert.equal(stockConflictBlocksSale(0,false),true);
  assert.equal(stockConflictBlocksSale(0,true),false);
  assert.equal(stockConflictBlocksSale(1,false),false);
  assert.equal(stockAlertLevel(0,5),"out");
  const s=readFileSync(new URL("../../apps/backoffice-web/src/components/pos/pos-sales-module.tsx", import.meta.url),"utf8");
  assert.match(s,/is_out_of_stock: stockConflictBlocksSale\(known.get\(product.id\)!, allowNegativeStock\)/);
  assert.match(s,/!allowNegativeStock && stockUnits !== null/);
});

const source=readFileSync(new URL("../../apps/backoffice-web/src/components/pos/pos-sales-module.tsx",import.meta.url),"utf8");
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)+a.length));
const checkoutCode=stripTypeScriptTypes([
  section("function buildCartSignature(", "function cloneCartItems("),
  section("function showPilotCheckoutStockConflict(", "async function retryPendingSubmit()")
].join("\n"));
function checkoutFixture({pilot=true,failStorage=false,failQueue=false}={}) {
  const messages=[],sent=[],reviews=[],forbidden=[],storage=new Map(),lookups=[];
  const noOp=()=>{};
  let keys=0, failure=new Error("Request timeout."), lookupResult={response:{ok:false,status:404},body:{error:{code:"pilot_checkout_not_found"}}};
  let queueFailure=failQueue;
  const ctx={
    Error,stockAlertPilot:pilot,outOfStockNotice:null,isSuphalakCounterScope:()=>true,allowNegativeStock:false,decodeStockConflict,stockConflictBlocksSale,matchesPilotCheckoutPayload,
    posScope:{tenantId:"fixture-tenant",branchId:"fixture-001"},
    pendingQueue:[],pendingPilotCheckout:null,pendingWholesale:null,
    pos118ManualKitchen:false,orderType:"takeaway",selectedTable:null,activeOrder:null,
    cart:[{product_id:"fixture",name:"Fixture sugar",quantity:2,price:30}],lastCommittedCartSignature:null,isBusy:false,
    checkoutRequestLockRef:{current:false},manualKitchenLockRef:{current:false},
    opticalRetailActive:false,posCurrencyResolved:true,committedWholesaleBill:()=>false,
    isEmptyOpenDineInBill:false,shift:{id:"fixture-shift",status:"open"},selectedDeliveryApp:null,deliveryExternalCode:"",
    pushSubmitMessage:m=>messages.push(m),localSaleLabel:(_th,en)=>en,localizeApiMessage:x=>x,
    setSubmitting:noOp,text:{submitting:"Submitting",submitFailed:"Failed",retrySafe:"retry",offlineStaged:"offline"},buildPos118ProvisionalCheckoutPreview:()=>null,
    pos118CheckoutPrintEnabled:false,deviceSalesBlocked:false,startupRetailKind:"general_sale",isOnline:true,quickMode:"home",hasBlockingPaymentOverlay:false,
    refreshTaxSettings:async()=>null,taxBreakdown:{grand_total:55,tax_total:0,lines:[]},summaryDiscount:5,subtotal:60,taxBaseTotal:55,
    selectedMember:{id:"member-fixture",name:"Fixture member",phone:"fixture",points:1,stamps:2},
    getCheckoutBlockingReason,shouldSkipDineInSubmit,buildCheckoutSubmitPayload,buildReviewOrder,
    newIdempotencyKey:()=> "fixture-key-"+(++keys),PENDING_QUEUE_KEY:"fixture-pending",pilotCheckoutRecoveryKey:()=>"fixture-recovery",readPilotCheckoutRecovery:()=>JSON.parse(storage.get("fixture-recovery")??"null"),
    POS_SCOPE_KEY:"fixture-scope",localStorage:{getItem:k=>k==="fixture-scope"?"fixture-tenant:fixture-001":storage.get(k)??null,setItem:(k,v)=>{if(failStorage||queueFailure&&k==="fixture-pending")throw Error("storage unavailable");storage.set(k,v);},removeItem:k=>storage.delete(k)},
    fetchJsonWithTimeout:async(url,init)=>{lookups.push([url,init]);return lookupResult;},
    setActiveOrder:v=>{ctx.activeOrder=v;},setSelectedMember:v=>{ctx.selectedMember=v;},setDiscountEditMode:noOp,
    setDiscountAmountInput:noOp,setDiscountPercentInput:noOp,
    enqueuePendingItem:(queue,item,queued_at)=>[...queue.filter(x=>x.idempotencyKey!==item.idempotencyKey),{...item,queued_at,retry_count:0}],
    setPendingQueue:q=>{ctx.pendingQueue=q;ctx.pendingPilotCheckout=q.find(x=>x.stockAlertPilotScope)??null;},
    dequeuePendingSubmit:k=>{if(JSON.parse(storage.get("fixture-recovery")??"null")?.idempotencyKey===k)storage.delete("fixture-recovery");ctx.setPendingQueue(ctx.pendingQueue.filter(x=>x.idempotencyKey!==k));},
    markPendingSubmitFailed:noOp,markConnectivityFromError:noOp,
    setOutOfStockNotice:v=>{ctx.outOfStockNotice=v;}, setProducts:noOp,
    setReviewOrder:r=>reviews.push(r),setTakeawayCreatingPreview:noOp,setCashReviewOrder:noOp,setTransferReviewOrder:noOp,
    setCashReceivedInput:noOp,setCashError:noOp,setReceiptSession:noOp,setReceiptSaving:noOp,setReceiptSaved:noOp,setReceiptError:noOp,
    extractApiErrorCode:()=>null,isConflictErrorCode:()=>false,isConnectivityIssueMessage:m=>m.includes("timeout"),
    setCart:v=>{if(!v.length)forbidden.push("clear cart");else ctx.cart=v;},setCartDrawerOpen:()=>forbidden.push("close cart"),enqueuePendingSubmit:()=>forbidden.push("automatic queue"),
    submitOrder:async payload=>{sent.push(JSON.parse(JSON.stringify(payload)));if(failure)throw failure;ctx.dequeuePendingSubmit(payload.idempotencyKey);return {id:"fixture-order",order_no:"FIXTURE",status:"queued",order_type:"takeaway",total_amount:55};}
  };
  runInNewContext(checkoutCode,ctx,{timeout:1000});
  return {ctx,sent,reviews,forbidden,storage,messages,lookups,keys:()=>keys,setFailure:v=>{failure=v;},setLookup:v=>{lookupResult=v;},setQueueFailure:v=>{queueFailure=v;}};
}
test("late checkout timeout preserves cart, discount, member; next explicit attempt uses same stored key and payload", async()=>{
  const f=checkoutFixture();const snapshot=JSON.stringify([f.ctx.cart,f.ctx.summaryDiscount,f.ctx.selectedMember]);
  await f.ctx.handleCheckout();
  assert.equal(f.sent.length,1);assert.equal(f.ctx.pendingQueue.length,1);
  assert.equal(JSON.parse(f.storage.get("fixture-pending"))[0].idempotencyKey,f.sent[0].idempotencyKey);
  assert.equal(JSON.stringify([f.ctx.cart,f.ctx.summaryDiscount,f.ctx.selectedMember]),snapshot);
  assert.deepEqual(f.forbidden,[]);
  f.setFailure(null);await f.ctx.handleCheckout();
  assert.equal(f.sent.length,2);assert.equal(f.keys(),1);
  assert.deepEqual(f.sent[0].payload,f.sent[1].payload);assert.equal(f.sent[0].idempotencyKey,f.sent[1].idempotencyKey);
  assert.equal(f.reviews.length,1);assert.equal(f.ctx.pendingQueue.length,0);assert.deepEqual(f.forbidden,[]);
});
test("changed bill after unknown timeout cannot send a new order or reuse the old key with changed data",async()=>{
  const f=checkoutFixture();await f.ctx.handleCheckout();f.ctx.cart[0].quantity=3;
  await f.ctx.handleCheckout();assert.equal(f.sent.length,1);assert.equal(f.keys(),1);assert.equal(f.ctx.pendingQueue.length,1);
  assert.ok(f.messages.some(x=>x.includes("Bill differs")));
});
test("definitive 409 with missing/late readback releases only the pending request and holds popup until dismissal",async()=>{
  const f=checkoutFixture();f.setFailure(Object.assign(new Error("409"),{insufficientStock:true,orderSubmitHttpStatus:409}));
  const before=JSON.stringify([f.ctx.cart,f.ctx.summaryDiscount,f.ctx.selectedMember]);
  await f.ctx.handleCheckout();assert.equal(f.ctx.pendingQueue.length,0);
  assert.equal(f.ctx.outOfStockNotice.checkoutLines.length,0);assert.equal(f.sent.length,1);
  await f.ctx.handleCheckout();assert.equal(f.sent.length,1);
  assert.equal(JSON.stringify([f.ctx.cart,f.ctx.summaryDiscount,f.ctx.selectedMember]),before);assert.deepEqual(f.forbidden,[]);
  f.ctx.outOfStockNotice=null;await f.ctx.handleCheckout();assert.equal(f.sent.length,2);
});
test("pilot storage failure stops POST; out-of-scope checkout keeps existing timeout behavior",async()=>{
  const f=checkoutFixture({failStorage:true});await f.ctx.handleCheckout();assert.equal(f.sent.length,0);
  const other=checkoutFixture({pilot:false});await other.ctx.handleCheckout();assert.equal(other.sent.length,1);
  assert.deepEqual(other.forbidden,["automatic queue","clear cart","close cart"]);
  assert.equal(other.storage.size,0);assert.equal(other.ctx.outOfStockNotice,null);
});
test("pilot request marker cannot auto replay or manually replay outside verified scope",()=>{
  assert.match(source,/if \(!nextPending \|\| nextPending.stockAlertPilotScope \|\| nextPending.idempotencyKey.startsWith/);
  assert.match(source,/const pendingPilotCheckout = isSuphalakCounterScope\(posScope.tenantId, posScope.branchId\) \? pendingQueue.find/);
  assert.match(source,/if \(pending\?\.stockAlertPilotScope\) \{\s*if \(pendingPilotCheckout\?\.idempotencyKey === pending.idempotencyKey\) await handleCheckout\(\);\s*return;/);
});


test("delayed HTTP 409 still returns definitive insufficient-stock rejection, no submit effects", async () => {
  const effects=[];
  const effect=()=>effects.push("unexpected");
  const requests=[];
  const payload={idempotencyKey:"fixture-late",payload:{shift_id:"fixture",order_type:"takeaway",channel:"walk_home",app_total_amount:20,items:[{product_id:"fixture",quantity:2,unit_price:10}]}};
  await assert.rejects(submitOrderWithEffects({payload,applyUiResult:true,
    fetchJsonWithTimeout:async(_url,init,timeout,retries)=>{
      requests.push([init.headers["x-idempotency-key"],timeout,retries]);
      await new Promise(resolve=>setTimeout(resolve,10));
      return {response:new Response(null,{status:409}),body:{error:{code:"insufficient_stock",message:"Insufficient stock."}}};
    },
    text:{orderUpdated:"updated",orderCreated:"created"},setIsOnline:effect,dequeuePendingSubmit:effect,setActiveOrder:effect,setCart:effect,setCartDrawerOpen:effect,refreshTables:effect,pushSubmitMessage:effect
  }),error=>error.insufficientStock===true&&error.orderSubmitHttpStatus===409&&decodeStockConflict(error.stockAlert).length===0);
  assert.deepEqual(requests,[["fixture-late",15000,0]]);assert.deepEqual(effects,[]);
});


test("unresolved checkout remains protected when pilot grant is lost or mode changes",async()=>{
  const f=checkoutFixture();await f.ctx.handleCheckout();const pending=f.ctx.pendingPilotCheckout;
  f.ctx.stockAlertPilot=false;
  await f.ctx.handleCheckout();assert.equal(f.sent.length,1);assert.equal(f.keys(),1);assert.equal(f.ctx.pendingPilotCheckout,pending);
  assert.deepEqual(f.forbidden,[]);assert.ok(f.messages.some(x=>x.includes("authorization is unavailable")));
  f.ctx.stockAlertPilot=true;f.setFailure(null);await f.ctx.handleCheckout();
  assert.equal(f.sent.length,2);assert.equal(f.sent[0].idempotencyKey,f.sent[1].idempotencyKey);
  assert.match(source,/outOfStockNotice.checkoutLines === undefined \|\| isSuphalakCounterScope\(posScope.tenantId, posScope.branchId\)/);
});


test("durable original request blocks duplicate even if generic pending queue was lost",async()=>{
  const f=checkoutFixture();await f.ctx.handleCheckout();
  const retained=JSON.parse(f.storage.get("fixture-recovery"));
  assert.equal(retained.stockAlertPilotBill.discountAmount,5);
  assert.equal(retained.stockAlertPilotBill.member.id,"member-fixture");
  assert.deepEqual(retained.stockAlertPilotBill.cart,f.ctx.cart);
  f.ctx.setPendingQueue([]);f.ctx.stockAlertPilot=false;await f.ctx.handleCheckout();
  assert.equal(f.sent.length,1);assert.equal(f.keys(),1);
  f.ctx.stockAlertPilot=true;f.setFailure(null);await f.ctx.handleCheckout();
  assert.equal(f.sent.length,2);assert.equal(f.sent[0].idempotencyKey,f.sent[1].idempotencyKey);assert.equal(f.storage.has("fixture-recovery"),false);
});

test("durable recovery is readable only for exact scope; authenticated reentry restores original bill",()=>{
  const actualTenant="5abc8248-7218-43fa-8e93-a3c64b74b81e",actualBranch="deb0edfd-28eb-4e4f-ac2b-b31521818f71";
  const recovery={idempotencyKey:"fixture-key",stockAlertPilotScope:{tenantId:actualTenant,branchId:actualBranch},
    payload:{order_type:"takeaway",channel:"walk_home"},
    stockAlertPilotBill:{cart:[{product_id:"fixture",quantity:2,name:"Fixture",price:30}],discountAmount:5,member:{id:"fixture-member"},activeOrder:null}};
  let readCount=0;
  const helper=stripTypeScriptTypes([section("function pilotCheckoutRecoveryKey(", "const PENDING_PAYMENT_QUEUE_KEY"),section("function readPilotCheckoutRecovery(", "const apiErrorTelemetrySentAt")].join("\n"));
  const ctx={isSuphalakCounterScope,readStoredJson:()=>{readCount++;return recovery;}};
  runInNewContext(helper,ctx);
  assert.equal(ctx.readPilotCheckoutRecovery(actualTenant,"other-branch"),null);
  assert.equal(ctx.readPilotCheckoutRecovery("other-tenant",actualBranch),null);
  assert.equal(readCount,0);
  assert.equal(ctx.readPilotCheckoutRecovery(actualTenant,actualBranch),recovery);
  const state={};
  Object.assign(ctx,{tenantId:actualTenant,branchId:actualBranch,nextScope:actualTenant+":"+actualBranch,
    pilotCheckoutRestoredScopeRef:{current:"other-scope"},setPendingQueue:fn=>{state.queue=fn([]);},
    enqueuePendingItem:(queue,entry)=>[...queue,entry],setCart:v=>state.cart=v,setActiveOrder:v=>state.activeOrder=v,
    setSelectedMember:v=>state.member=v,setDiscountEditMode:v=>state.mode=v,
    setDiscountAmountInput:v=>state.discount=v,setDiscountPercentInput:()=>{}});
  runInNewContext(stripTypeScriptTypes(section("if (pilotCheckoutRestoredScopeRef.current !== nextScope) {","\n        }\n\n        setStockAlertAccess").replaceAll("\\n","\n")),ctx);
  assert.equal(state.queue[0],recovery);assert.equal(state.cart,recovery.stockAlertPilotBill.cart);
  assert.equal(state.member,recovery.stockAlertPilotBill.member);assert.equal(state.discount,"5");
});

test("committed order recovery uses original request ID and server snapshot even after shift and tax change", async()=>{
  const f=checkoutFixture();await f.ctx.handleCheckout();
  f.ctx.shift={id:"new-shift",status:"open"};
  f.ctx.refreshTaxSettings=async()=>{throw Error("must not refresh tax to recover confirmed order");};
  const saved=f.sent[0];
  const review={order_id:"original-order",order_no:"FIXTURE",order_type:"takeaway",channel:"walk_home",created_at:"fixture",
    total_amount:55,discount_amount:5,tax_total:0,tax_lines:[],member_code:"member-fixture",member_name:"Fixture member",member_phone:"fixture",member_points:1,member_stamps:2,
    items:[{...saved.stockAlertPilotBill.cart[0],notes:null}]};
  f.setLookup({response:{ok:true,status:200},body:{data:{order_id:review.order_id,order_no:review.order_no,status:"queued",paid_total:0,review}}});
  await f.ctx.handleCheckout();
  assert.equal(f.sent.length,1);assert.equal(f.keys(),1);
  assert.equal(f.lookups[0][0],"/api/pos/sales?resource=pilot-checkout-recovery&request_id="+saved.idempotencyKey);
  assert.equal(f.lookups[0][1].method,"GET");assert.equal(f.ctx.activeOrder.id,"original-order");
  assert.equal(f.reviews[0],review);assert.equal(f.ctx.pendingQueue.length,0);
  assert.equal(f.storage.has("fixture-recovery"),false);assert.deepEqual(f.forbidden,[]);
});

test("missing, denied, or already paid recovery does not create a new order across shifts", async()=>{
  const f=checkoutFixture();await f.ctx.handleCheckout();f.ctx.shift=null;
  await f.ctx.handleCheckout();assert.equal(f.sent.length,1);assert.equal(f.keys(),1);
  f.setLookup({response:{ok:false,status:403},body:{error:{code:"pilot_checkout_scope_denied"}}});
  await f.ctx.handleCheckout();assert.equal(f.sent.length,1);
  f.setLookup({response:{ok:true,status:200},body:{data:{order_id:"old",order_no:"FIXTURE",status:"paid",paid_total:55,review:null}}});
  await f.ctx.handleCheckout();assert.equal(f.sent.length,1);assert.equal(f.reviews.length,0);
  assert.equal(f.ctx.pendingQueue.length,1);assert.deepEqual(f.forbidden,[]);
});

test("partial pre-send storage write rolls back only new marker; earlier unresolved request survives", async()=>{
  const f=checkoutFixture({failQueue:true});await f.ctx.handleCheckout();
  assert.equal(f.sent.length,0);assert.equal(f.storage.has("fixture-recovery"),false);assert.equal(f.ctx.pendingQueue.length,0);
  f.setQueueFailure(false);f.ctx.cart[0].quantity=3;await f.ctx.handleCheckout();
  assert.equal(f.sent.length,1);assert.equal(f.sent[0].payload.items[0].quantity,3);
  const original=f.storage.get("fixture-recovery");
  f.setQueueFailure(true);await f.ctx.handleCheckout();
  assert.equal(f.sent.length,1);assert.equal(f.storage.get("fixture-recovery"),original);assert.equal(f.ctx.pendingQueue.length,1);
});

test("wholesale scanner blocks pending pilot and durable marker before cart mutation", ()=>{
  const block=section("wholesaleScanAddRef.current = (product, quantity) => {","const stock = product.stock_on_hand_units;");
  const ctx={wholesaleScanAddRef:{current:null},isBusy:false,isOnline:true,checkoutRequestLockRef:{current:false},
    activeOrder:null,pendingWholesale:null,pendingPilotCheckout:{idempotencyKey:"fixture"},
    posScope:{tenantId:"fixture",branchId:"fixture"},readPilotCheckoutRecovery:()=>null,
    shift:{status:"open"},reviewOrder:null,cashReviewOrder:null,transferReviewOrder:null,receiptSession:null};
  runInNewContext(block+"return {status:'would-add'}; };",ctx);
  const product={is_active:true,wholesale_unit_price:10,price:20,wholesale_minimum:1};
  assert.equal(ctx.wholesaleScanAddRef.current(product,1).status,"unavailable");
  ctx.pendingPilotCheckout=null;ctx.readPilotCheckoutRecovery=()=>({idempotencyKey:"fixture"});
  assert.equal(ctx.wholesaleScanAddRef.current(product,1).status,"unavailable");
  ctx.readPilotCheckoutRecovery=()=>null;
  assert.equal(ctx.wholesaleScanAddRef.current(product,1).status,"would-add");
});

test("read-only checkout recovery authorizes exact scope and cashier; no shift or write operation",async()=>{
  const route=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/sales/route.ts",import.meta.url),"utf8");
  const body=route.slice(route.indexOf("async function readPilotCheckoutOrder("),route.indexOf("export async function GET(request: Request)"));
  const filters=[],tables=[];
  const ctx={stockAlertPilotForScope:async scope=>scope.allowed,requirePermission:(_s,p)=>assert.equal(p,"sale:create"),
    fail:(code,_msg,status)=>({code,status}),ok:data=>({data,headers:new Headers()}),
    SUPHALAK_WHOLESALE_NOTE:"wholesale",
    getSupabaseServiceClient:()=>({from:table=>{
      tables.push(table);
      const query={select:()=>query,eq:(key,val)=>{filters.push([key,val]);return query;},
        maybeSingle:async()=>({data:{id:"order",order_no:"FIXTURE",status:"queued",paid_total:0,total_amount:55,discount_amount:5,tax_total:0,metadata:{}},error:null}),
        gt:()=>query,limit:async()=>({data:[{id:"line",product_id:"item",name:"Item",quantity:1,unit_price:60}],error:null})};
      return query;
    }})};
  runInNewContext(stripTypeScriptTypes(body),ctx);
  const id="pos-sale-12345678-1234-1234-1234-123456789abc",session={tenant_id:"tenant",branch_id:"001",user_id:"cashier"};
  assert.equal((await ctx.readPilotCheckoutOrder({allowed:false,session},id)).status,403);assert.equal(tables.length,0);
  assert.equal((await ctx.readPilotCheckoutOrder({allowed:true,session},"invalid")).status,422);assert.equal(tables.length,0);
  const result=await ctx.readPilotCheckoutOrder({allowed:true,session},id);
  assert.equal(result.data.review.order_id,"order");assert.deepEqual(tables,["orders","order_items"]);
  for(const pair of [["tenant_id","tenant"],["branch_id","001"],["created_by","cashier"],["request_id",id],["order_type","takeaway"],["channel","walk_home"]])
    assert.ok(filters.some(filter=>JSON.stringify(filter)===JSON.stringify(pair)));
  assert.equal(filters.some(x=>x[0]==="shift_id"),false);
  assert.match(route,/if \(searchParams.get\("resource"\) === "pilot-checkout-recovery"\)/);
  assert.match(body,/if \(!await stockAlertPilotForScope\(scope\)\)/);
});

test("timed-out existing order update recovers retained Order ID, not current order or shift; no second POST", async()=>{
  const f=checkoutFixture();
  const retained="12345678-1234-1234-1234-123456789abc";
  f.ctx.activeOrder={id:retained,status:"queued",order_type:"takeaway"};
  await f.ctx.handleCheckout();
  assert.equal(f.sent[0].payload.order_id,retained);
  assert.equal(f.keys(),1);
  f.ctx.activeOrder={id:"different-current-order",status:"queued"};
  f.ctx.shift=null;
  const review={order_id:retained,order_no:"FIXTURE",order_type:"takeaway",channel:"walk_home",created_at:"fixture",
    total_amount:55,discount_amount:5,tax_total:0,tax_lines:[],member_code:null,member_name:null,member_phone:null,member_points:null,member_stamps:null,
    items:[{...f.sent[0].stockAlertPilotBill.cart[0],notes:null}]};
  f.setLookup({response:{ok:true,status:200},body:{data:{order_id:retained,order_no:review.order_no,status:"queued",paid_total:0,review,legacy_member_snapshot_missing:true}}});
  await f.ctx.handleCheckout();
  assert.equal(f.lookups[0][0],"/api/pos/sales?resource=pilot-checkout-recovery&request_id="+f.sent[0].idempotencyKey+"&order_id="+retained);
  assert.equal(f.lookups[0][1].method,"GET");
  assert.equal(f.sent.length,1);assert.equal(f.keys(),1);assert.equal(f.ctx.activeOrder.id,retained);
  assert.equal(f.reviews[0].member_code,"member-fixture");assert.equal(f.reviews[0].member_name,"Fixture member");
  assert.equal(f.reviews[0].member_points,1);assert.ok(f.messages.some(m=>m.includes("not a verified current server snapshot")));
  assert.equal(f.ctx.pendingQueue.length,0);
  assert.equal(f.storage.has("fixture-recovery"),false);assert.deepEqual(f.forbidden,[]);
});

test("unverified existing update remains held for manager; never retry POST even within original open shift",async()=>{
  const f=checkoutFixture(),retained="12345678-1234-1234-1234-123456789abc";
  f.ctx.activeOrder={id:retained,status:"queued",order_type:"takeaway"};
  await f.ctx.handleCheckout();
  const before=JSON.stringify([f.ctx.cart,f.ctx.selectedMember,f.ctx.summaryDiscount]);
  const base={order_id:retained,order_no:"FIXTURE",order_type:"takeaway",channel:"walk_home",created_at:"fixture",
    total_amount:55,discount_amount:5,tax_total:0,tax_lines:[],member_code:"member-fixture",member_name:"Fixture member",member_phone:"fixture",member_points:1,member_stamps:2,
    items:[{...f.sent[0].stockAlertPilotBill.cart[0],notes:null}]};
  const result=review=>({response:{ok:true,status:200},body:{data:{order_id:review.order_id,order_no:review.order_no,status:"queued",paid_total:0,review}}});
  const cases=[
    {response:{ok:false,status:404},body:{error:{code:"pilot_checkout_not_found"}}},
    {response:{ok:false,status:403},body:{error:{code:"pilot_checkout_scope_denied"}}},
    result({...base,order_id:"another-order"}),
    result({...base,total_amount:56}),
    result({...base,items:[{...base.items[0],quantity:99}]}),
    result({...base,member_code:null}),
    {response:{ok:true,status:200},body:{data:{order_id:retained,order_no:base.order_no,status:"queued",paid_total:0,
      review:{...base,member_code:null},legacy_member_snapshot_missing:true}}},
    {response:{ok:true,status:200},body:{data:{order_id:retained,order_no:base.order_no,status:"paid",paid_total:55,review:null}}}
  ];
  for(const lookup of cases){f.setLookup(lookup);await f.ctx.handleCheckout();
    assert.equal(f.sent.length,1);assert.equal(f.keys(),1);assert.equal(f.reviews.length,0);
    assert.equal(f.ctx.pendingQueue.length,1);assert.equal(f.storage.has("fixture-recovery"),true);
    assert.equal(JSON.stringify([f.ctx.cart,f.ctx.selectedMember,f.ctx.summaryDiscount]),before);}
});

test("Order ID fallback uses same tenant/branch/cashier/mode and cannot cross scope, bypass query errors, or switch order",async()=>{
  const route=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/sales/route.ts",import.meta.url),"utf8");
  const body=route.slice(route.indexOf("async function readPilotCheckoutOrder("),route.indexOf("export async function GET(request: Request)"));
  const retained="12345678-1234-1234-1234-123456789abc",request="pos-sale-87654321-1234-1234-1234-123456789abc";
  const queries=[],session={tenant_id:"tenant",branch_id:"001",user_id:"cashier"};
  let stored={id:retained,request_id:"previous-key",tenant_id:"tenant",branch_id:"001",created_by:"cashier",order_type:"takeaway",channel:"walk_home",
    order_no:"FIXTURE",status:"queued",paid_total:0,total_amount:55,discount_amount:5,tax_total:0,metadata:{}};
  let requestError=false;
  const ctx={stockAlertPilotForScope:async scope=>scope.allowed,requirePermission:(_s,p)=>assert.equal(p,"sale:create"),
    fail:(code,_msg,status)=>({code,status}),ok:data=>({data,headers:new Headers()}),SUPHALAK_WHOLESALE_NOTE:"wholesale",
    getSupabaseServiceClient:()=>({from:table=>{
      const filters={};queries.push({table,filters});
      const query={select:()=>query,eq:(k,v)=>{filters[k]=v;return query;},gt:()=>query,
        maybeSingle:async()=>requestError&&filters.request_id?{error:{}}:{data:Object.entries(filters).every(([k,v])=>stored[k]===v)?stored:null,error:null},
        limit:async()=>({data:[{id:"line",product_id:"item",name:"Item",quantity:1,unit_price:60}],error:null})};return query;
    }})};
  runInNewContext(stripTypeScriptTypes(body),ctx);
  const read=(s=session,id=retained,key=request,allowed=true)=>ctx.readPilotCheckoutOrder({allowed,session:s},key,id);
  assert.equal((await read(session,retained,request,false)).status,403);
  assert.equal((await read(session,"bad")).status,422);
  assert.equal((await read(session,retained,request.replace("pos-sale-","pos-sale-rw-"))).status,422);
  assert.equal(queries.length,0);
  const recovered=await read();assert.equal(recovered.data.review.order_id,retained);assert.equal(recovered.data.legacy_member_snapshot_missing,true);
  assert.equal(queries.length,3);assert.equal(queries[0].filters.request_id,request);assert.equal(queries[1].filters.id,retained);
  for(const q of queries.slice(0,2))assert.deepEqual([q.filters.tenant_id,q.filters.branch_id,q.filters.created_by,q.filters.order_type,q.filters.channel],["tenant","001","cashier","takeaway","walk_home"]);
  for(const scope of [{...session,tenant_id:"other"},{...session,branch_id:"002"},{...session,user_id:"another-cashier"}]){
    queries.length=0;assert.equal((await read(scope)).status,404);assert.equal(queries.length,2);assert.equal(queries.some(q=>q.table!=="orders"),false);
  }
  for(const order of [{...stored,order_type:"dine_in"},{...stored,channel:"delivery"}]){
    const original=stored;stored=order;assert.equal((await read()).status,404);stored=original;
  }
  queries.length=0;const original=stored;stored={...stored,request_id:request.replace("pos-sale-","pos-sale-rw-")};
  assert.equal((await read()).data.review,null);assert.equal(queries.length,2);stored=original;
  queries.length=0;stored={...stored,metadata:{tax_lines:[],member_code:"verified"}};assert.equal((await read()).data.legacy_member_snapshot_missing,false);stored=original;
  queries.length=0;requestError=true;assert.equal((await read()).status,503);assert.equal(queries.length,1);requestError=false;
  queries.length=0;stored={...stored,request_id:request,id:"different-order"};const conflict=await read();
  assert.equal(conflict.data.review,null);assert.equal(queries.length,1);
});


test("Suphalak sales removes the permanent stock summary without removing pending-order recovery", () => {
  assert.doesNotMatch(source, /data-testid="suphalak-stock-alerts"|scanStockBlocked|cartStockAlerts/);
  assert.match(source, /stockAlertPilot && pendingPilotCheckout \? \(/);
  assert.match(source, /data-testid="suphalak-checkout-unresolved"/);
  assert.match(source, /ตรวจสอบ\/ลองคำขอเดิม/);
  assert.match(source, /!outOfStockNotice\.pilotScan \|\| stockAlertPilot/);
  assert.match(source, /if \(outOfStockNotice\.pilotScan\) window\.requestAnimationFrame\(\(\) => \{[\s\S]*?state: "resume"[\s\S]*?focusRetailScanner\(document\)/);
});

test("stock rejection popup retains earlier conflict and preserves behavior outside the pilot", () => {
  const code=stripTypeScriptTypes(section("function showOutOfStockNotice(", "  useLayoutEffect(() => {\n    if (!stockAlertPilot)"));
  const messages=[],events=[];
  const context={stockAlertPilot:true,outOfStockNotice:null,text:{productOutOfStock:"Out"},pushSubmitMessage:m=>messages.push(m),
    SUPHALAK_SCAN_STOCK_QUEUE_EVENT:"fixture-queue", CustomEvent:class {constructor(type,init){this.type=type;Object.assign(this,init);}},
    window:{dispatchEvent:event=>events.push(event)}};
  context.setOutOfStockNotice=next=>{context.outOfStockNotice=typeof next==="function"?next(context.outOfStockNotice):next;};
  runInNewContext(code,context);
  context.showOutOfStockNotice("Fixture A");
  assert.equal(context.outOfStockNotice.productName,"Fixture A");
  assert.equal(context.outOfStockNotice.pilotScan,true);
  context.showOutOfStockNotice("Fixture B");
  assert.equal(context.outOfStockNotice.productName,"Fixture A");
  const checkout={productName:"Existing bill conflict",checkoutLines:[]};
  context.outOfStockNotice=checkout;
  context.showOutOfStockNotice("Fixture B");
  assert.equal(context.outOfStockNotice,checkout);
  assert.deepEqual(messages,[]);
  assert.equal(events.length,2);
  assert.ok(events.every(event=>event.detail.state==="pause"));
  context.stockAlertPilot=false;context.outOfStockNotice=null;
  context.showOutOfStockNotice("Other tenant");
  assert.equal(context.outOfStockNotice.pilotScan,undefined);
  assert.deepEqual(messages,["Out: Other tenant"]);
});

test("lookup rejection requests only the authenticated pilot popup and keeps the unavailable fallback", () => {
  const controller=readFileSync(new URL("../../apps/backoffice-web/src/components/pos/pos-general-sale-table-controller.tsx",import.meta.url),"utf8");
  const start=controller.indexOf("        if (product.is_active === false || product.is_out_of_stock === true) {");
  const end=controller.indexOf("        if (rwScan &&",start);
  assert.ok(start>=0&&end>start);
  const block=controller.slice(start,end);
  const run=({scoped=true,granted=true,optical=false,active=true,handled=true,product={is_active:true,is_out_of_stock:true,name:"Fixture"},general=true}={})=>{
    const status={textContent:"",dataset:{tone:"pending"}};
    const events=[];
    const fn=new Function("suphalakCounter","rwKeyboardGrantCurrent","generalSaleActive","opticalActive","product","status","scanCode","lang","window","CustomEvent","SUPHALAK_SCAN_STOCK_NOTICE_EVENT",block);
    class FixtureEvent {constructor(type,init){this.type=type;Object.assign(this,init);}}
    fn(scoped,granted,general,optical,{...product,is_active:active},status,"fixture","th",{dispatchEvent:event=>{events.push(event);return !handled;}},FixtureEvent,"fixture-event");
    return {status,events};
  };
  const allowed=run();
  assert.equal(allowed.events.length,1);
  assert.equal(allowed.events[0].cancelable,true);
  assert.equal(allowed.events[0].detail.productName,"Fixture");
  assert.equal(allowed.status.textContent,"");
  assert.equal(allowed.status.dataset.tone,undefined);
  for(const options of [{scoped:false},{granted:false},{optical:true},{active:false},{general:false}]){
    const result=run(options);
    assert.equal(result.events.length,0);
    assert.equal(result.status.dataset.tone,"error");
  }
  assert.equal(run({handled:false}).status.dataset.tone,"error");
});


test("queued retail scans wait during a scoped stock popup and resume at most once after explicit dismissal", () => {
  const controller=readFileSync(new URL("../../apps/backoffice-web/src/components/pos/pos-general-sale-table-controller.tsx",import.meta.url),"utf8");
  const part=(a,b)=>controller.slice(controller.indexOf(a),controller.indexOf(b,controller.indexOf(a)+a.length));
  const code=stripTypeScriptTypes([
    part("const cancelPausedStockScans = () => {","    const removeScanner = () => {"),
    part("const resumePausedStockScans = () => {","    const ensureScanner = () => {")
  ].join("\n"));
  const calls=[], status={textContent:"",dataset:{}}, first={code:"fixture-A",quantity:2,quantityRevision:7}, second={code:"fixture-B",quantity:1,quantityRevision:8};
  const ctx={stockScanPaused:false,stockScanResumeRequested:false,scanBusy:false,destroyed:false,suphalakCounter:true,
    rwKeyboardGrantCurrent:true,generalSaleAllowed:true,generalSaleActive:true,opticalActive:false,
    document:{visibilityState:"visible"},visibleRwDialogs:()=>[],scannerInput:{isConnected:true},scannerStatus:status,scannerSubmit:{},
    scanQueue:[first,second],lang:"en",submitScan:(...args)=>calls.push(args)};
  const fn=runInNewContext(code+"; ({onStockScanQueue,resumePausedStockScans})",ctx);
  const event=state=>({detail:{state}});
  fn.onStockScanQueue(event("pause"));
  assert.equal(ctx.stockScanPaused,true);
  fn.resumePausedStockScans();
  assert.equal(calls.length,0);
  ctx.scanBusy=true;fn.onStockScanQueue(event("resume"));
  assert.equal(calls.length,0);
  assert.equal(ctx.scanQueue.length,2);
  ctx.scanBusy=false;fn.resumePausedStockScans();
  assert.equal(calls.length,1);assert.equal(calls[0][0],"fixture-A");assert.equal(calls[0][4],2);assert.equal(calls[0][5],7);
  assert.equal(ctx.scanQueue.length,1);
  fn.onStockScanQueue(event("resume"));assert.equal(calls.length,1);
  fn.onStockScanQueue(event("pause"));ctx.rwKeyboardGrantCurrent=false;fn.onStockScanQueue(event("resume"));
  assert.equal(calls.length,1);assert.equal(ctx.scanQueue.length,0);
  assert.equal(status.dataset.tone,"error");assert.match(status.textContent,/1 queued scans were not added/);
  assert.match(controller,/if \(stockScanPaused\) \{\s*resumePausedStockScans\(\);\s*\} else \{\s*const nextCode = scanQueue\.shift/);
  assert.match(controller,/if \(!nextSuphalakCounter\) cancelPausedStockScans\(\)/);
});


test("wholesale stock rejection is returned only on the existing stock guards and rendered in its active scanner modal", () => {
  const code=stripTypeScriptTypes(section("    wholesaleScanAddRef.current = (product, quantity) => {","  });\n  useLayoutEffect(() => {\n    if (!retailWholesale"));
  const ctx={wholesaleScanAddRef:{current:null},isBusy:false,isOnline:true,checkoutRequestLockRef:{current:false},
    activeOrder:null,pendingWholesale:null,pendingPilotCheckout:null,readPilotCheckoutRecovery:()=>null,posScope:{tenantId:"fixture",branchId:"001"},
    shift:{status:"open"},reviewOrder:null,cashReviewOrder:null,transferReviewOrder:null,receiptSession:null,
    allowNegativeStock:false,cartRef:{current:[]},SUPHALAK_WHOLESALE_NOTE:"wholesale",
    setCart:fn=>{ctx.cartRef.current=fn(ctx.cartRef.current);},showOutOfStockNotice:()=>{throw Error("hidden modal");}};
  runInNewContext(code,ctx);
  const product={id:"fixture",name:"Fixture",is_active:true,price:30,wholesale_unit_price:20,wholesale_minimum:1,stock_on_hand_units:1};
  const soldOut=ctx.wholesaleScanAddRef.current({...product,is_out_of_stock:true,stock_on_hand_units:0},1);
  assert.equal(soldOut.status,"unavailable");assert.equal(soldOut.stockRejected,true);
  const insufficient=ctx.wholesaleScanAddRef.current(product,2);
  assert.equal(insufficient.status,"unavailable");assert.equal(insufficient.stockRejected,true);
  assert.equal(ctx.cartRef.current.length,0);
  const invalid=ctx.wholesaleScanAddRef.current({...product,is_active:false},1);
  assert.equal(invalid.status,"unavailable");assert.equal(invalid.stockRejected,undefined);
  const valid=ctx.wholesaleScanAddRef.current(product,1);
  assert.equal(valid.status,"added");assert.equal(ctx.cartRef.current.length,1);
  assert.equal(ctx.cartRef.current[0].quantity,1);
  const dialog=readFileSync(new URL("../../apps/backoffice-web/src/components/pos/suphalak-wholesale-scan-dialog.ts",import.meta.url),"utf8");
  const start=dialog.indexOf('      if(result?.status==="unavailable" && result.stockRejected===true){');
  const end=dialog.indexOf('      if(result?.status!=="added")',start);
  assert.ok(start>=0&&end>start);
  const classes=[],status={textContent:"",classList:{add:v=>classes.push(v)}};
  const present=new Function("result","status","product","t",dialog.slice(start,end));
  present(insufficient,status,product,(_th,en)=>en);
  assert.equal(status.textContent,"Insufficient stock: Fixture · not added to bill");
  assert.deepEqual(classes,["text-red-700"]);
  assert.match(dialog,/if \(!accepted && waiting.length\)/);
  assert.match(dialog,/queued scans stopped; scan again/);
});
