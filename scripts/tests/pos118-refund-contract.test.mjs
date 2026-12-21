import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {parseRefundRequest,parseRefundConfirmation,parseRefundRecovery,parseRefundReservation,parseRefundSummary,parseRefundQuote} from "../../apps/backoffice-web/src/lib/pos118/checkout-contract.ts";
const id=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const terms={order_id:id(1),request_id:id(2),refund_satang:28500,return_stock:false,reason:"Synthetic"};
const request={action:"prepare",...terms,manager_pin:"529104"};
test("PIN authorization is separate from cash handover; terms cannot be changed",()=>{
 assert.deepEqual(parseRefundRequest(request),request);
 assert.deepEqual(parseRefundRequest({action:"finish",...terms,cash_returned:true}),{action:"finish",...terms,cash_returned:true});
 for(const patch of [{cash_returned:true},{return_stock:null},{manager_pin:"12"},{refund_satang:0},{reason:" "},{tenant_id:id(1)}])
  assert.throws(()=>parseRefundRequest({...request,...patch}));
 assert.throws(()=>parseRefundRequest({action:"finish",...terms,cash_returned:false}));
 assert.throws(()=>parseRefundRequest({action:"finish",...terms,cash_returned:true,manager_pin:"529104"}));
});
test("refund confirmation reconciles exact id, full amount and stock choice",()=>{
 const result={status:"recorded",refund:{refund_id:id(3),order_id:id(1),refund_satang:28500,return_stock:false,duplicate_request:false,restored_quantity:0,restored_ingredient_count:0}};
 assert.deepEqual(parseRefundConfirmation(result,terms),result);
 for(const change of [{refund_satang:1},{return_stock:true},{order_id:id(4)},{restored_quantity:1}])
  assert.throws(()=>parseRefundConfirmation({...result,refund:{...result.refund,...change}},terms));
});
test("reservation replay never authorizes another payout and PIN is not persisted",()=>{
 const reservation={status:"reserved",order_id:id(1),request_id:id(2),refund_satang:28500,return_stock:false,duplicate_request:false};
 assert.deepEqual(parseRefundReservation(reservation,terms),reservation);
 assert.equal(parseRefundReservation({...reservation,duplicate_request:true},terms).duplicate_request,true);
 assert.throws(()=>parseRefundReservation({...reservation,request_id:id(9)},terms));
 assert.deepEqual(parseRefundRecovery({stage:"finish",terms}),{stage:"finish",terms});
 assert.throws(()=>parseRefundRecovery({stage:"prepare",terms:request}));
 assert.deepEqual(parseRefundReservation({status:"pin_limited",retry_after_seconds:40},terms),{status:"pin_limited",retry_after_seconds:40});
});
test("candidate shift total and refund lookup are reconciled, not a complete cash drawer report",()=>{
 const shift={shift_id:id(5),candidate_gross_cash_satang:100,recorded_cash_refund_satang:200,candidate_net_cash_satang:-100,unreconciled_count:1,gross_cash_satang:300,gross_transfer_satang:40,net_cash_satang:100,opening_cash_satang:500,opening_plus_net_sales_cash_satang:600};
 assert.deepEqual(parseRefundSummary(shift),shift);
 assert.throws(()=>parseRefundSummary({...shift,candidate_net_cash_satang:0}));
 assert.throws(()=>parseRefundSummary({...shift,net_cash_satang:0}));
 assert.throws(()=>parseRefundSummary({...shift,gross_cash_satang:50}));
 assert.throws(()=>parseRefundSummary({...shift,opening_plus_net_sales_cash_satang:0}));
 assert.deepEqual(parseRefundSummary({...shift,opening_cash_satang:null,opening_plus_net_sales_cash_satang:null}),{...shift,opening_cash_satang:null,opening_plus_net_sales_cash_satang:null});
 assert.throws(()=>parseRefundSummary({...shift,opening_cash_satang:null}));
 assert.deepEqual(parseRefundQuote({status:"pending",order_no:"POS118-Synthetic",terms}),{status:"pending",order_no:"POS118-Synthetic",terms});
 assert.deepEqual(parseRefundQuote({status:"eligible",order_id:id(1),order_no:"POS118-Synthetic",refund_satang:28500}),{status:"eligible",order_id:id(1),order_no:"POS118-Synthetic",refund_satang:28500});
});
test("refund endpoint default-off, exact manager role, explicit confirmation, no PIN logging",()=>{
 const route=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/pos118-refund/route.ts",import.meta.url),"utf8");
 for(const s of ['POS118_FULL_CASH_REFUND_ENABLED','isPos118TakeawayTarget(scope)','["owner","manager"].includes(s.role)','pos118RecoveryKey(scope)','requirePermission(scope,"sales:list:view")','pos118_prepare_full_cash_refund_v1','pos118_finish_full_cash_refund_v1','p_cash_returned:request.cash_returned'])assert.ok(route.includes(s),s);
 assert.ok(!route.includes("console."));
 const ui=readFileSync(new URL("../../apps/backoffice-web/src/components/pos-preview/pos118-manager-refund.tsx",import.meta.url),"utf8");
 for(const s of ['save(state)','setPin("")','setFresh(!response.duplicate_request)','q.status==="pending"','!returned','ห้ามจ่ายซ้ำ','ไม่ใช่ยอดลิ้นชัก'])assert.ok(ui.includes(s),s);
 assert.ok(!ui.includes("sessionStorage.setItem(key,JSON.stringify(input))"));
});
