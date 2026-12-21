import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {parseCheckoutRequest,parseCreated,parsePaid,parseVoided,parseRecovery} from "../../apps/backoffice-web/src/lib/pos118/checkout-contract.ts";
const id=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const line=(rev,price,qty,product)=>({product_id:id(product),price_kind:"regular",quantity:qty,policy_revision:rev,selection:{choices:rev?[{ingredient_id:id(8),quantity:1}]:[],expected_unit_satang:price}});
const order={action:"create",request_id:id(1),order_type:"takeaway",lines:[line(5,9400,2,2),line(0,2500,4,3)],discount_satang:300,expected_total_satang:28500};
const cash={action:"cash",request_id:id(4),order_id:id(5),paid_satang:28500,cash_received_satang:30000};
const receipt={order_id:id(5),order_no:"POS118-test",order_type:"takeaway",method:"cash",paid_at_iso:"2026-12-21T12:00:00Z",total_satang:28500,paid_satang:28500,tax_satang:0,cash_received_satang:30000,change_satang:1500,subtotal_satang:28800,discount_satang:300,lines:[
 {item_id:id(10),name:"Menu",quantity:2,unit_satang:9400,line_total_satang:18800,notes:"Ingredient"},
 {item_id:id(11),name:"Legacy menu",quantity:4,unit_satang:2500,line_total_satang:10000,notes:null}
]};
const paid={order_id:id(5),status:"completed",duplicate_request:false,total_satang:28500,paid_satang:28500,receipt};
test("mixed cart transport preserves configured and unconfigured lines",()=>{
 assert.deepEqual(parseCheckoutRequest(order),order);assert.deepEqual(parseCheckoutRequest(cash),cash);
 assert.equal(parseCreated({order_id:id(5),status:"queued",duplicate_request:false,total_satang:28500},order).total_satang,28500);
 for(const v of [{...order,tenant_id:id(8)},{...order,order_type:"dine_in"},{...order,expected_total_satang:28499},{...order,expected_total_satang:0},{...order,lines:[line(0,9400,0,2)]},{...order,lines:[{...line(0,9400,2,2),selection:line(5,9400,2,2).selection}]},{...cash,cash_received_satang:28499}]) assert.throws(()=>parseCheckoutRequest(v));
 assert.throws(()=>parseCreated({order_id:id(5),status:"cancelled",duplicate_request:false,total_satang:28500},order));
});
test("receipt data is accepted only when committed amounts, line totals and received cash reconcile",()=>{
 const result=parsePaid(paid,cash);assert.equal(result.order.total_amount,285);assert.equal(result.order.change_amount,15);assert.equal(result.items[1].line_total,100);
 for(const r of [{...receipt,order_type:"dine_in"},{...receipt,change_satang:1499},{...receipt,paid_at_iso:""},{...receipt,discount_satang:299},{...receipt,tax_satang:1},{...receipt,lines:[receipt.lines[0],{...receipt.lines[1],item_id:receipt.lines[0].item_id}]},{...receipt,lines:[{...receipt.lines[0],line_total_satang:18799},receipt.lines[1]]}]) assert.throws(()=>parsePaid({...paid,receipt:r},cash));
 assert.throws(()=>parsePaid({...paid,order_id:id(99)},cash));
 assert.equal(parsePaid({...paid,duplicate_request:true},cash).duplicate_request,true);
});
test("default-off endpoint uses verified scope, canonical RPC and routed queue only after new committed cash payment",()=>{
 const route=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/pos118-checkout/route.ts",import.meta.url),"utf8");
 for(const v of ["POS118_ORDER_TX_ENABLED","POS118_CASHIER_QUOTE_ENABLED","POS118_INGREDIENT_CHOICES_ENABLED","requirePosSession()","sale:create","receipts:view","loadPosRuntimeDevicePolicyForSession","requireTenantFeature","p_session:s.id","pos118_create_order_v1","pos118_cash_pay_v1","parsePaid(result.data,request)","if(!paid.duplicate_request)after","queueRoutedSalesReceipt","appendPosDeadLetter","private, no-store"])assert.ok(route.includes(v),v);
 assert.doesNotMatch(route,/pos118_unpaid_void_v1|\.insert\(|\.update\(|\.delete\(/);
});

test("replacement transport is scoped to the original order and exact amount",()=>{
 const request={...order,action:"replace",order_id:id(5)};
 assert.deepEqual(parseCheckoutRequest(request),request);
 const result={original_order_id:id(5),order_id:id(6),status:"queued",duplicate_request:false,total_satang:28500};
 assert.equal(parseCreated(result,request).order_id,id(6));
 for(const r of [{...result,original_order_id:id(99)},{...result,order_id:id(5)},{...result,total_satang:28499},{...result,status:"completed"}])assert.throws(()=>parseCreated(r,request));
 assert.equal(parseCreated({...result,status:"completed",duplicate_request:true},request).status,"completed");
 const route=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/pos118-checkout/route.ts",import.meta.url),"utf8");
 for(const v of ['if(request.action==="replace"||request.action==="void")','["owner","manager"].includes(s.role)','requirePermission(scope,"sales:list:view")','pos118_replace_unpaid_takeaway_v1','pos118_replace_requote','(request.action==="create"||request.action==="replace")&&request.discount_satang!==0'])assert.ok(route.includes(v),v);
});

test("standalone unpaid void is exact, recoverable and never a paid refund",()=>{
 const request={action:"void",order_id:id(5),expected_total_satang:28500};
 assert.deepEqual(parseCheckoutRequest(request),request);
 const result={status:"cancelled",order_id:id(5),total_satang:28500,already_cancelled:false,restored_ingredient_count:1,restored_quantity:4};
 assert.deepEqual(parseVoided(result,request),result);
 assert.throws(()=>parseVoided({...result,status:"completed"},request));
 assert.throws(()=>parseVoided({...result,total_satang:28499},request));
 assert.throws(()=>parseCheckoutRequest({...request,paid_satang:28500}));
 for(const kind of ["void","voided"])assert.deepEqual(parseRecovery({kind,request}),{kind,request});
 const route=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/pos118-checkout/route.ts",import.meta.url),"utf8");
 assert.ok(route.includes("pos118_cancel_unpaid_takeaway_v1"));
 const ui=readFileSync(new URL("../../apps/backoffice-web/src/components/pos-preview/pos118-takeaway-checkout.tsx",import.meta.url),"utf8");
 for(const v of ['ยืนยันยกเลิกและคืนสต๊อก','save({kind:"voided",request:pending.request})','!voidConfirmed','ไม่คืนสต๊อกซ้ำ'])assert.ok(ui.includes(v),v);
});
