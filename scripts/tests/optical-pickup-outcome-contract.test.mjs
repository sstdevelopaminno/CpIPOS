import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const src=(path)=>readFileSync(new URL("../../apps/backoffice-web/src/"+path,import.meta.url),"utf8");
const route=src("app/api/pos/optical/work-orders/[workOrderId]/payments/route.ts");
const ui=src("components/pos/pos-optical-pickup-balance-dialog.tsx");
const rpc=route.indexOf('rpc("optical_post_deposit_tx"');
test("pickup marks only explicit pre-RPC rejections",()=>{
 assert.ok(rpc>0);
 const pre=route.slice(0,rpc);
 assert.ok(pre.includes('response.headers.set("X-Optical-Transaction-State","not-started")'));
 for(const code of ["optical_finance_currency_not_ready","optical_deposit_disabled","optical_payment_invalid","optical_transfer_manager_required","optical_transfer_proof_required"])
  assert.ok(pre.includes('return rejectBeforeTransaction("'+code+'"'),code);
 assert.doesNotMatch(route.slice(rpc),/not-started|rejectBeforeTransaction/);
 assert.match(route.slice(rpc),/p_tenant_id:scope.session.tenant_id,p_branch_id:scope.session.branch_id/);
 assert.match(route.slice(rpc),/p_shift_id:shift.id,p_request_id:body!.request_id/);
});
test("pickup UI uses saved key and never prompts for new tender during an ambiguous retry",()=>{
 assert.ok(ui.includes("const retry=saved!==null"));
 assert.ok(ui.includes("saved??reservePickupAttempt(orderId,remaining,total)"));
 assert.ok(ui.includes("request_id:attempt.key,amount_lak:attempt.amount"));
 assert.ok(ui.includes("releaseRejectedPickupAttempt(orderId,attempt,retry,res)"));
 assert.ok(ui.includes("inFlight.current||busy||settled||!ready"));
 assert.ok(ui.includes("Number(body.data.remaining_amount)!==0"));
 assert.ok(ui.includes("Number(body.data.paid_total)!==total"));
 assert.ok(ui.includes("โดยไม่รับเงินเพิ่ม"));
 assert.ok(ui.includes("requestOpticalWorkOrderPrint(orderId,paymentId)"));
 assert.ok(ui.includes("onSettled(orderId,body.data.payment_id)"));
 assert.ok(!ui.includes("requestId.current"));
});
