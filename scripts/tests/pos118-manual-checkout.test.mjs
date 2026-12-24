import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {getCheckoutBlockingReason, shouldSkipDineInSubmit, buildReviewOrder} from '../../apps/backoffice-web/src/components/pos/features/checkout-flow.ts';
import {portionRevision,matchesPortionDraft} from "../../apps/backoffice-web/src/lib/pos/pos118-portion-cart.ts";
const src=readFileSync(new URL('../../apps/backoffice-web/src/components/pos/pos-sales-module.tsx',import.meta.url),'utf8');
function section(a,b){return src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)+a.length));}
const js=stripTypeScriptTypes([
  section("function buildCartSignature(", "function cloneCartItems("),
  section("function hasUnconfirmedPos118KitchenCart(", "function buildDineInAutoSendJob("),
  section("async function handleCheckout()", "async function retryPendingSubmit()")
].join('\n'));
function fixture({committed=false,busy=false,taxFailure=false}={}){
  const msg=[],review=[],submitting=[],forbidden=[];
  const noOp=()=>{};
  const failWrite=(...args)=>{forbidden.push(args);throw Error("synthetic fixture forbids transaction writes");};
  const items=[{product_id:"fixture-food",name:"Fixture food",quantity:1,price:40}];
  const ctx={
    pos118ManualKitchen:true,orderType:"dine_in",selectedTable:{id:"fixture-table",active_session_id:"fixture-session"},
    activeOrder:committed?{id:"fixture-order",order_no:"FIXTURE",status:"queued",order_type:"dine_in",table_id:"fixture-table",total_amount:40,tax_total:0,created_at:"2026-12-24T03:00:00Z"}:null,
    portionRevision,matchesPortionDraft,portionMode:false,total:40,cart:items,cartRef:{current:items},portionEnrolled:false,hasStoredPortionPending:()=>false,lastCommittedCartSignature:null,isBusy:busy,checkoutRequestLockRef:{current:false},manualKitchenLockRef:{current:false},manualKitchenPendingCreateRef:{current:new Map()},
    pushSubmitMessage:m=>msg.push(m),localSaleLabel:(_th,en)=>en,localizeApiMessage:x=>x,
    opticalRetailActive:false,posCurrencyResolved:true,committedWholesaleBill:()=>false,pendingWholesale:null,
    isEmptyOpenDineInBill:false,shift:{id:"fixture-shift",status:"open"},selectedDeliveryApp:null,deliveryExternalCode:"",
    setSubmitting:v=>submitting.push(v),text:{submitting:"Submitting",submitFailed:"Failed",retrySafe:"retry"},
    buildPos118ProvisionalCheckoutPreview:()=>null,pos118CheckoutPrintEnabled:true,deviceSalesBlocked:false,startupRetailKind:null,
    isOnline:true,quickMode:"dine_in",hasBlockingPaymentOverlay:false,
    refreshTaxSettings:async()=>{if(taxFailure)throw Error("fixture tax unavailable");return null;},
    taxBreakdown:{grand_total:40,tax_total:0,lines:[]},summaryDiscount:0,taxBaseTotal:40,
    getCheckoutBlockingReason,shouldSkipDineInSubmit,buildReviewOrder,
    setReviewOrder:r=>review.push(r),setTakeawayCreatingPreview:noOp,setCashReviewOrder:noOp,
    setTransferReviewOrder:noOp,setCashReceivedInput:noOp,setCashError:noOp,setReceiptSession:noOp,
    setReceiptSaving:noOp,setReceiptSaved:noOp,setReceiptError:noOp,
    extractApiErrorCode:()=>null,isConflictErrorCode:()=>false,markConnectivityFromError:noOp,isConnectivityIssueMessage:()=>false,
    submitOrder:failWrite,enqueuePendingSubmit:failWrite,newIdempotencyKey:()=>{throw Error("unexpected create key");}
  };
  runInNewContext(js,ctx,{timeout:1000});
  if(committed)ctx.lastCommittedCartSignature=ctx.buildCartSignature(items);
  return {ctx,msg,review,submitting,forbidden};
}
test("uncommitted table: checkout yields visible instruction, no transaction",async()=>{
 const f=fixture();await f.ctx.handleCheckout();
 assert.ok(f.msg.some(s=>s.includes("Confirm the kitchen order before payment")));
 assert.equal(f.review.length,0);assert.equal(f.forbidden.length,0);assert.equal(f.ctx.checkoutRequestLockRef.current,false);
});
test("confirmed table: existing order opens payment review without submitting sale again",async()=>{
 const f=fixture({committed:true});await f.ctx.handleCheckout();
 assert.equal(f.review.length,1);assert.equal(f.review[0].order_id,"fixture-order");assert.equal(f.review[0].total_amount,40);
 assert.equal(f.forbidden.length,0);assert.equal(f.ctx.checkoutRequestLockRef.current,false);assert.equal(f.submitting.at(-1),false);
});
test("busy/tax read error: feedback and checkout lock released, no mutation",async()=>{
 const b=fixture({busy:true});await b.ctx.handleCheckout();assert.ok(b.msg.some(s=>s.includes("Another action is in progress")));assert.equal(b.forbidden.length,0);
 const f=fixture({committed:true,taxFailure:true});await f.ctx.handleCheckout();
 assert.ok(f.msg.some(s=>s.startsWith("Failed")));assert.equal(f.review.length,0);
 assert.equal(f.forbidden.length,0);assert.equal(f.ctx.checkoutRequestLockRef.current,false);assert.equal(f.submitting.at(-1),false);
});

test("unresolved create blocks checkout even when visible cart matches server snapshot",async()=>{
 const f=fixture({committed:true});f.ctx.manualKitchenPendingCreateRef.current.set("fixture-session",{});
 await f.ctx.handleCheckout();
 assert.equal(f.review.length,0);assert.equal(f.forbidden.length,0);
});

test("enrolled ingredient-priced bill cannot enter legacy payment review",async()=>{
 const f=fixture({committed:true});f.ctx.portionEnrolled=true;
 await f.ctx.handleCheckout();
 assert.ok(f.msg.some(s=>s.includes("Ingredient-priced bill payment is not released")));
 assert.equal(f.review.length,0);assert.equal(f.forbidden.length,0);
});

test("committed scoped bill opens revision-bound payment review without legacy writes",async()=>{
 const f=fixture({committed:true});const c=f.ctx;
 c.portionEnrolled=true;c.portionMode=true;c.activeOrder.portion_revision=1;c.activeOrder.discount_amount=0;
 c.cart[0].pos118_portion={retain:true};c.cart[0].pos118_order_id=c.activeOrder.id;c.cart[0].pos118_revision=1;
 c.lastCommittedCartSignature=c.buildCartSignature(c.cart);
 await c.handleCheckout();
 assert.equal(f.review.length,1);assert.equal(f.review[0].portion_revision,1);assert.equal(f.review[0].total_amount,40);
 assert.equal(f.forbidden.length,0);
 c.summaryDiscount=5;c.total=35;
 await c.handleCheckout();assert.equal(f.review.length,1);assert.equal(f.forbidden.length,0);
});
