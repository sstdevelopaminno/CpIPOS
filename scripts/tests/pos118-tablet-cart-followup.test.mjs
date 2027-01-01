import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { isPos118ChoiceScope, POS118_CHOICE_SCOPE } from "../../apps/backoffice-web/src/lib/pos/pos118-existing-choice.ts";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
const css = read("apps/backoffice-web/src/app/preview/pos/hua-pos-orientation.css");
function section(start,end) {
  const a = sales.indexOf(start), b = sales.indexOf(end,a+start.length);
  assert.ok(a >= 0 && b > a);
  return sales.slice(a,b);
}
const closeScope = sales.match(/const pos118CloseCartOnTableBrowser = ([^;]+);/)[1];
const drawerOpen = sales.match(/<PosCartDrawer open=\{([^}]+)\}/)[1];
test("registered POS-118 browser closes stale drawer without a print bridge; other scopes retain behavior", () => {
  assert.match(sales, /const pos118ExactFoodScope = pos118ManualKitchen && isPos118ChoiceScope\(\{/);
  for (const [scope, printer, browser, expected] of [
    [POS118_CHOICE_SCOPE,false,true,false],
    [POS118_CHOICE_SCOPE,false,false,true],
    [POS118_CHOICE_SCOPE,true,true,false],
    [{...POS118_CHOICE_SCOPE,tenant_id:"other"},false,true,true],
    [{...POS118_CHOICE_SCOPE,branch_id:"other"},false,true,true],
    [{...POS118_CHOICE_SCOPE,device_id:"other"},false,true,true],
    [{...POS118_CHOICE_SCOPE,device_code:"other"},false,true,true],
    [{},false,true,true],
    [{},true,true,false], // Preserve the previous native pilot behavior.
  ]) {
    const context = {pos118CheckoutPrintEnabled:printer,pos118ExactFoodScope:isPos118ChoiceScope(scope),showTableBrowser:browser,cartDrawerOpen:true};
    context.pos118CloseCartOnTableBrowser = runInNewContext(closeScope,context);
    assert.equal(runInNewContext(drawerOpen,context),expected);
  }
  assert.match(sales,/if \(pos118CloseCartOnTableBrowser && showTableBrowser\) setCartDrawerOpen\(false\);/);
});
const cancelCode = stripTypeScriptTypes([
  section("async function cancelEmptyOpenBill()", "function requestCancelBill()"),
  section("async function cancelActiveOrder(", "const [restaurantQrReviewPolicy")
].join("\n"));
function fixture({exact=true,ok=true,active=false} = {}) {
  const table={id:"A",status:"occupied",active_session_id:"session",active_order_id:active?"order":null};
  const other={id:"B",status:"occupied",active_session_id:"other",active_order_id:"other"};
  const order={id:"order",table_id:"A",status:"queued"};
  const calls=[], state={}, notes=[];
  const ctx={
    pos118ExactFoodScope:exact,isBusy:false,orderType:"dine_in",quickMode:"dine_in",
    selectedTable:table,selectedTableRef:{current:table},activeOrder:active?order:null,cartRef:{current:[]},
    text:{cancelBillProcessing:"working",cancelBillSuccess:"cancelled",cancelBillPinRequired:"pin"},
    fetchJsonWithTimeout:async (...args)=>{calls.push(args);return {response:{ok},body:ok?{}:{error:{message:"failed"}}};},
    clearClosedBillUiState:opts=>{state.clear=opts;},
    invalidateTableUiContext:()=>{state.invalidated=true;},
    setPosTables:fn=>{state.tables=fn([table,other]);},
    pushSubmitMessage:msg=>notes.push(msg),markConnectivityFromError:()=>{},localizeApiMessage:x=>x,
    isTableSalesMode:mode=>mode==="dine_in",
    fetchPosTablesRef:{current:async()=>[]},window:{setTimeout:fn=>fn()},
  };
  for(const name of ["setCancelBillSubmitting","setCartDrawerOpen","setDineInSessionBillNo","setSelectedTable","setActiveOrder","setLastCommittedCartSignature","setCart","setQuickMode","setOrderType","setTableBrowserOpen","setDeliveryFlowState"])ctx[name]=value=>{state[name]=value;};
  runInNewContext(cancelCode,ctx,{timeout:1000});
  return {ctx,order,calls,state,notes,other};
}
for (const active of [false,true]) {
  const kind=active?"approved active":"empty";
  const invoke = f => active?f.ctx.cancelActiveOrder(f.order,"approval"):f.ctx.cancelEmptyOpenBill();
  test(kind+" cancellation returns to the existing table browser only after server success",async()=>{
    const f=fixture({active});
    await invoke(f);
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0][1].method,"POST");
    if(active) assert.equal(JSON.parse(f.calls[0][1].body).cancellation_approval_id,"approval");
    assert.equal(f.state.setCartDrawerOpen,false);
    assert.equal(f.state.setTableBrowserOpen,true);
    assert.equal(f.state.tables[0].status,"available");
    assert.equal(f.state.tables[1],f.other);
    assert.equal(f.notes.at(-1),"cancelled");
    assert.equal(f.state.setCancelBillSubmitting,false);
  });
  test(kind+" rejection leaves the cart open; non-target success adds no new close action",async()=>{
    const fail=fixture({active,ok:false});await invoke(fail);
    assert.equal(fail.state.setCartDrawerOpen,undefined);
    assert.equal(fail.state.setTableBrowserOpen,undefined);
    assert.equal(fail.state.clear,undefined);
    assert.equal(fail.notes.at(-1),"failed");
    const other=fixture({active,exact:false});await invoke(other);
    assert.equal(other.state.setCartDrawerOpen,undefined);
    assert.equal(other.state.setTableBrowserOpen,true);
  });
}
test("active bill cancellation still requires approval and performs no request without it",async()=>{
  const f=fixture({active:true});await f.ctx.cancelActiveOrder(f.order);
  assert.equal(f.calls.length,0);assert.equal(f.notes.at(-1),"pin");
});
test("confirmation labels are scoped, disabled rules and handler are preserved",()=>{
  const panel=section("manualKitchenConfirmation={","onOpenWholesaleScan=");
  assert.match(panel,/pos118ExactFoodScope \? localSaleLabel\("ยืนยันการสั่งอาหาร", "Confirm food order"\) : localSaleLabel\("ยืนยันเข้าครัว"/);
  assert.match(panel,/pos118ExactFoodScope \? localSaleLabel\("ไม่มีรายการอาหารใหม่ให้ยืนยัน"/);
  assert.match(panel,/disabled=\{deviceSalesBlocked \|\| !isOnline[^]*?!hasUnconfirmedPos118KitchenCart\(\)\}/);
  assert.match(panel,/onClick=\{\(\) => void confirmPos118Kitchen\(\)\}/);
});
test("larger hit targets are limited to the existing server-scoped POS-118 cart drawer",()=>{
  assert.match(css,/\.pos-app-root\[data-hua-pos118-ui="true"\] \.posui-cart-drawer \.posui-cart-item__sum \.posui-cart-action \{\s*width: 44px;\s*min-width: 44px;\s*min-height: 44px;/);
  assert.match(css,/\.pos-app-root\[data-hua-pos118-ui="true"\] \.posui-cart-drawer \.posui-cart-item__sum \{\s*gap: 7px;/);
});

test("existing checkout and print feedback move inside the same bill summary only for the exact station",()=>{
  const panel = read("apps/backoffice-web/src/components/pos-ui/pos-payment-panel.tsx");
  const cart = section("function renderCartContent()", "billSummaryFeedback={feedbackInsideBillSummary ? feedback : undefined}");
  const placement = cart.match(/const feedbackInsideBillSummary = ([^;]+);/)[1];
  for(const [scope,optical,grocery,expected] of [
    [POS118_CHOICE_SCOPE,false,false,true],
    [POS118_CHOICE_SCOPE,true,false,false],
    [POS118_CHOICE_SCOPE,false,true,false],
    [{...POS118_CHOICE_SCOPE,tenant_id:"other"},false,false,false],
    [{...POS118_CHOICE_SCOPE,branch_id:"other"},false,false,false],
    [{...POS118_CHOICE_SCOPE,device_id:"other"},false,false,false],
    [{...POS118_CHOICE_SCOPE,device_code:"other"},false,false,false],
    [{},false,false,false],
  ]) assert.equal(runInNewContext(placement,{pos118ExactFoodScope:isPos118ChoiceScope(scope),opticalRetailActive:optical,groceryRetail:grocery}),expected);
  assert.match(cart,/const checkoutFeedback = pos118ManualKitchen && submitMessage \? \([^]*?role="status" aria-live="polite"[^]*?\{submitMessage\}/);
  assert.match(cart,/const foodPrintFeedback = pos118DirectFoodPrint && \(pos118KitchenPrint.current\?\.status === "failed" \|\| pos118KitchenPrint.current\?\.status === "unknown"\)/);
  assert.match(cart,/const feedback = <>\{checkoutFeedback\}\{foodPrintFeedback\}<\/>;/);
  assert.match(cart,/\{!feedbackInsideBillSummary \? feedback : null\}\s*<PosPaymentPanel/);
  assert.match(sales,/billSummaryFeedback=\{feedbackInsideBillSummary \? feedback : undefined\}/);
  assert.match(panel,/billSummaryFeedback\?: ReactNode;/);
  assert.match(panel,/<div className="posui-bill-summary-card">\s*\{showBillNo[^]*?<strong>\{billNo\}<\/strong>[^]*?\{billSummaryFeedback\}\s*\{showPaymentMethod/);
  assert.equal((panel.match(/\{billSummaryFeedback\}/g)||[]).length,1);
  assert.match(cart,/feedbackInsideBillSummary\s*\? "min-w-0 break-words py-1 text-sm text-slate-900"/);
});
