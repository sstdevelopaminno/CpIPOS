import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import vm from "node:vm";
import {POS118_INGREDIENT_PRICE_SCOPE as target} from "../../apps/backoffice-web/src/lib/pos118/ingredient-price-scope.ts";
import {isPos118FoodPrintJob} from "../../apps/backoffice-web/src/lib/pos118/food-print-retry-policy.ts";
const base = {tenant_id:target.tenant_id,branch_id:target.branch_id,order_id:"synthetic-order",printer_role:"receipt",status:"failed"};
const food = {...base,idempotency_key:"pos118-direct-food:synthetic-order",
 metadata:{request_source:"pos118_direct_food_confirm",document_type:"food_order",routing_runtime_device_code:"POS-118"},
 payload_json:{document_type:"food_order"}};
test("failed POS118 food confirmations are not receipts despite using a receipt printer",()=>{
 assert.equal(isPos118FoodPrintJob(food,target),true);
 // A spool/worker may lose metadata, but its dedicated idempotency key remains.
 assert.equal(isPos118FoodPrintJob({...food,metadata:null,payload_json:null},target),true);
 assert.equal(isPos118FoodPrintJob({...base,metadata:{request_source:"pos118_direct_food_confirm"}},target),true);
 assert.equal(isPos118FoodPrintJob({...base,metadata:{routing_runtime_device_code:"POS-118"},payload_json:{document_type:"food_order"}},target),true);
 assert.equal(isPos118FoodPrintJob({...base,metadata:{routing_runtime_device_code:"POS-118",document_type:"food_order"}},target),true);
});
test("ordinary receipts, other devices, branches and tenants retain original retry behavior",()=>{
 for(const record of [
  {...food,tenant_id:"other-tenant"},{...food,branch_id:"other-branch"},
  {...base,metadata:{request_source:"receipt_history_reprint",routing_runtime_device_code:"POS-118",document_type:"receipt"}},
  {...base,metadata:{routing_runtime_device_code:"POS-119",document_type:"food_order"},payload_json:{document_type:"food_order"}},
  {...base,idempotency_key:null,metadata:null,payload_json:null},
  {...base,idempotency_key:"receipt:synthetic-order",metadata:["food_order"]},
 ])assert.equal(isPos118FoodPrintJob(record,target),false);
});
test("generic receipt reprint fails closed before changing job status or starting physical processing",()=>{
 const source = readFileSync(new URL("../../apps/backoffice-web/src/lib/printing/print-service.ts",import.meta.url),"utf8");
 const reprint = source.slice(source.indexOf("export async function reprintOrderReceipt"),source.indexOf("export async function enqueuePrintJobsForOrderSnapshot"));
 const guard = reprint.indexOf("if (isPos118FoodPrintJob(failed, POS118_INGREDIENT_PRICE_SCOPE))");
 assert.ok(guard>0 && guard<reprint.indexOf("await updatePrintJobStatus(failed.id") && guard<reprint.indexOf("await processJob(failed.id)"));
 assert.match(reprint,/if \(isPos118FoodPrintJob\(failed, POS118_INGREDIENT_PRICE_SCOPE\)\) \{\s*throw new Error\("pos118_food_order_reprint_blocked"\);\s*\}/);
 for(const scope of ['.eq("tenant_id", auth.tenantId!)','.eq("branch_id", auth.branchId!)','.eq("order_id", orderId)','.eq("printer_role", "receipt")','.eq("status", "failed")'])assert.ok(reprint.indexOf(scope)>0&&reprint.indexOf(scope)<guard);
 assert.doesNotMatch(reprint.slice(guard,reprint.indexOf("await updatePrintJobStatus(failed.id")),/process\.env|enqueuePrintJob/);
 assert.ok(reprint.includes('mode: "retried_failed_job"'));
});

test("real reprint function never resets a failed food job, while ordinary jobs still retry",async()=>{
 const source = readFileSync(new URL("../../apps/backoffice-web/src/lib/printing/print-service.ts",import.meta.url),"utf8");
 const code = stripTypeScriptTypes(source.slice(source.indexOf("export async function reprintOrderReceipt"),source.indexOf("export async function enqueuePrintJobsForOrderSnapshot")).replace("export async function","async function"));
 async function attempt(row,role="manager"){
  const filters=[],mutations=[],processed=[];
  const auth={tenantId:row.tenant_id,branchId:row.branch_id,branchRole:role};
  const query={select(){return this},eq(key,value){filters.push([key,value]);return this},order(){return this},
   async limit(n){assert.equal(n,1);return {data:[row],error:null}}};
  const fn=vm.runInNewContext(code+"\nreprintOrderReceipt",{
   ensureManagerOrOwner:a=>{if(!["manager","owner"].includes(a.branchRole))throw Error("forbidden_role")},
   processPrintJob:async id=>{processed.push(id);return row},
   getSupabaseServiceClient:()=>({from(table){assert.equal(table,"print_jobs");return query}}),
   loadReceiptStoreProfile:async()=>null,resolveCustomReceiptVisibility:async()=>null,
   POS118_INGREDIENT_PRICE_SCOPE:target,isPos118FoodPrintJob,
   updatePrintJobStatus:async(id,patch)=>{mutations.push([id,patch.status]);return row},
  });
  let result, error;try{result=await fn(auth,row.order_id)}catch(e){error=e.message}
  return {result,error,filters,mutations,processed};
 }
 const rejected=await attempt({...food,id:"food-id"});
 assert.equal(rejected.error,"pos118_food_order_reprint_blocked");assert.deepEqual(rejected.mutations,[]);assert.deepEqual(rejected.processed,[]);
 assert.deepEqual(rejected.filters,[["tenant_id",target.tenant_id],["branch_id",target.branch_id],["order_id",food.order_id],["printer_role","receipt"],["status","failed"]]);
 const receipt=await attempt({...base,id:"receipt-id",metadata:{document_type:"receipt"}});
 assert.equal(receipt.result.mode,"retried_failed_job");assert.deepEqual(receipt.mutations,[["receipt-id","pending"]]);assert.deepEqual(receipt.processed,["receipt-id"]);
 const other=await attempt({...food,id:"other-id",tenant_id:"other-tenant"});
 assert.equal(other.result.mode,"retried_failed_job");assert.deepEqual(other.mutations,[["other-id","pending"]]);assert.deepEqual(other.processed,["other-id"]);
 const denied=await attempt({...food,id:"food-id"},"staff");
 assert.equal(denied.error,"forbidden_role");assert.deepEqual(denied.mutations,[]);assert.deepEqual(denied.processed,[]);
});
