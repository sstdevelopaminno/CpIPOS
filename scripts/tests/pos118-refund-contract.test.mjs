import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {parseRefundRequest,parseRefundConfirmation} from "../../apps/backoffice-web/src/lib/pos118/checkout-contract.ts";
const id=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const request={order_id:id(1),request_id:id(2),refund_satang:28500,return_stock:false,reason:"Synthetic",manager_pin:"529104",cash_returned:true};
test("full refund terms expressly require manual cash handover, stock choice and PIN",()=>{
 assert.deepEqual(parseRefundRequest(request),request);
 for(const patch of [{cash_returned:false},{return_stock:null},{manager_pin:"12"},{refund_satang:0},{reason:" "},{tenant_id:id(1)}])
  assert.throws(()=>parseRefundRequest({...request,...patch}));
});
test("refund confirmation reconciles exact id, full amount and stock choice",()=>{
 const result={status:"recorded",refund:{refund_id:id(3),order_id:id(1),refund_satang:28500,return_stock:false,duplicate_request:false,restored_quantity:0,restored_ingredient_count:0}};
 assert.deepEqual(parseRefundConfirmation(result,request),result);
 assert.deepEqual(parseRefundConfirmation({status:"pin_limited",retry_after_seconds:40},request),{status:"pin_limited",retry_after_seconds:40});
 for(const change of [{refund_satang:1},{return_stock:true},{order_id:id(4)},{restored_quantity:1}])
  assert.throws(()=>parseRefundConfirmation({...result,refund:{...result.refund,...change}},request));
});
test("refund endpoint default-off, exact manager role, explicit confirmation, no PIN logging",()=>{
 const route=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/pos118-refund/route.ts",import.meta.url),"utf8");
 for(const s of ['POS118_FULL_CASH_REFUND_ENABLED','isPos118TakeawayTarget(scope)','["owner","manager"].includes(s.role)','pos118RecoveryKey(scope)','requirePermission(scope,"sales:list:view")','pos118_confirm_full_cash_refund_v1','p_cash_returned:request.cash_returned'])assert.ok(route.includes(s),s);
 assert.ok(!route.includes("console."));
});
