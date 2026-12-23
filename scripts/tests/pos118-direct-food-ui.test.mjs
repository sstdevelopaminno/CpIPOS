import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {parseDirectFoodCommand,parseDirectCreated,onDirectCreated,parseTransferTerms,correctRejectedTransfer,parseDirectCancelTerms,parseDirectCancelled,parseTransferPaid,transferConfirmation,parseRecovery,newReplacement} from "../../apps/backoffice-web/src/lib/pos118/checkout-contract.ts";
import {parseRecoveryBills,parseRecoveryTerms,parseRecoveryCommand,parseRecoveryResult} from "../../apps/backoffice-web/src/lib/pos118/unpaid-recovery-contract.ts";
const id=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const create={action:"create",request_id:id(1),order_type:"takeaway",lines:[{product_id:id(2),price_kind:"regular",quantity:1,policy_revision:0,selection:{choices:[],expected_unit_satang:2500}}],discount_satang:0,expected_total_satang:2500};
const created={order_id:id(3),status:"queued",total_satang:2500,duplicate_request:false,food_confirmation:"queued",print_job_id:id(4)};
const terms={order_id:id(3),request_id:id(5),expected_total_satang:2500,received_satang:2500,reference_no:"TEST1234",confirmed_received:true};
const cancel={order_id:id(3),request_id:id(6),expected_total_satang:2500,reason:"Synthetic",no_funds_confirmed:true,kitchen_stopped_confirmed:false};
const ready=onDirectCreated(created,create);
test("direct food mode, original request and committed print identity survive reload",()=>{
 assert.deepEqual(parseDirectFoodCommand({action:"create",request:create}),{action:"create",request:create});
 assert.deepEqual(parseRecovery({kind:"direct_create",request:create}),{kind:"direct_create",request:create});
 assert.equal(parseDirectCreated(created,create).print_job_id,id(4));
 assert.equal(ready.direct_food,true);assert.deepEqual(parseRecovery(JSON.parse(JSON.stringify(ready))),ready);
 assert.equal(onDirectCreated({...created,status:"completed",duplicate_request:true,food_confirmation:"check_existing"},create).kind,"check_history");
 assert.throws(()=>parseDirectCreated({...created,print_job_id:null},create));
 assert.throws(()=>parseDirectCreated({...created,food_confirmation:"check_existing"},create));
 assert.throws(()=>newReplacement(ready,[],id(8)));
 assert.throws(()=>parseDirectFoodCommand({action:"create",request:{...create,tenant_id:id(9)}}));
});
test("transfer requires exact checked received amount, normalized bank reference and immutable recovery",()=>{
 assert.deepEqual(parseTransferTerms({...terms,reference_no:" test-1234 "}),terms);
 for(const v of [{...terms,confirmed_received:false},{...terms,received_satang:2499},{...terms,reference_no:"!"},{...terms,scope:id(8)}])assert.throws(()=>parseTransferTerms(v));
 assert.deepEqual(parseRecovery({kind:"transfer",request:terms}),{kind:"transfer",request:terms});
 assert.deepEqual(parseRecovery({kind:"transfer_confirmed",request:terms}),{kind:"transfer_confirmed",request:terms});
 const receipt={order_id:id(3),order_no:"SYNTH",order_type:"takeaway",method:"bank_transfer",reference_no:"TEST1234",manual_confirmed:true,paid_at_iso:"2026-12-22T11:00:00Z",total_satang:2500,paid_satang:2500,tax_satang:0,cash_received_satang:0,change_satang:0,subtotal_satang:2500,discount_satang:0,lines:[{item_id:id(7),name:"Synthetic",quantity:1,unit_satang:2500,line_total_satang:2500,notes:null}]};
 const paid={order_id:id(3),status:"completed",duplicate_request:false,total_satang:2500,paid_satang:2500,receipt};
 const parsed=parseTransferPaid(paid,terms,"takeaway");
 assert.equal(parsed.order.cash_received,0);assert.equal(parsed.order.method,"bank_transfer");
 for(const v of [{...receipt,method:"cash"},{...receipt,reference_no:"WRONG"},{...receipt,cash_received_satang:2500},{...receipt,manual_confirmed:false},{...receipt,order_type:"dine_in"}])assert.throws(()=>parseTransferPaid({...paid,receipt:v},terms,"takeaway"));
 const api={order_id:id(3),paid_satang:2500,duplicate_request:false,print_status:"deferred",receipt:{...parsed.order,items:parsed.items}};
 assert.equal(transferConfirmation(api,terms).paid_satang,2500);
 assert.throws(()=>transferConfirmation({...api,receipt:{...api.receipt,change_amount:25}},terms));
 assert.throws(()=>transferConfirmation({...api,print_status:"printed"},terms));
});
test("manager cancellation terms omit PIN and validate actual disposition",()=>{
 assert.deepEqual(parseDirectCancelTerms(cancel),cancel);
 assert.deepEqual(parseDirectFoodCommand({action:"cancel",request:cancel,manager_pin:"1234"}),{action:"cancel",request:cancel,manager_pin:"1234"});
 assert.throws(()=>parseDirectCancelTerms({...cancel,manager_pin:"1234"}));
 assert.throws(()=>parseDirectCancelTerms({...cancel,no_funds_confirmed:false}));
 const pending={kind:"direct_void",request:cancel,original:ready};
 assert.deepEqual(parseRecovery(JSON.parse(JSON.stringify(pending))),pending);
 assert.throws(()=>parseRecovery({...pending,request:{...cancel,manager_pin:"1234"}}));
 assert.throws(()=>parseRecovery({...pending,original:{...ready,direct_food:undefined}}));
 assert.deepEqual(parseRecovery({...pending,kind:"direct_voided"}),{...pending,kind:"direct_voided"});
 const cancelled={status:"cancelled",order_id:id(3),request_id:id(6),disposition:"suppressed_unattempted",duplicate_request:false};
 assert.equal(parseDirectCancelled(cancelled,cancel).status,"cancelled");
 assert.throws(()=>parseDirectCancelled({...cancelled,disposition:"manual_kitchen_stop"},cancel));
 assert.equal(parseDirectCancelled({...cancelled,disposition:"manual_kitchen_stop"},{...cancel,kitchen_stopped_confirmed:true}).status,"cancelled");
});
test("orphan direct recovery retains explicit kitchen stop without storing PIN",()=>{
 const bill={order_id:id(3),order_no:"SYNTH",order_type:"takeaway",total_satang:2500,direct_food:true};
 assert.deepEqual(parseRecoveryBills([bill]),[bill]);
 const original={order_id:id(3),request_id:id(6),expected_total_satang:2500,reason:"Synthetic",no_cash_confirmed:true,direct_food:true,kitchen_stopped_confirmed:true};
 assert.deepEqual(parseRecoveryTerms(original),original);
 assert.throws(()=>parseRecoveryTerms({...original,kitchen_stopped_confirmed:false}));
 assert.deepEqual(parseRecoveryCommand({action:"cancel",...original,manager_pin:"1234"}),{action:"cancel",...original,manager_pin:"1234"});
 assert.equal(parseRecoveryResult({status:"cancelled",order_id:id(3),request_id:id(6),disposition:"manual_kitchen_stop",duplicate_request:true},original).status,"cancelled");
});
test("server-only dormant route, exact scope, read-only recovery and new tender queue only",()=>{
 const read=p=>readFileSync(new URL("../../apps/backoffice-web/src/"+p,import.meta.url),"utf8");
 const api=read("app/api/pos/pos118-direct-food/route.ts"),server=read("lib/pos118/takeaway-cashier-server.ts"),ui=read("components/pos-preview/pos118-takeaway-checkout.tsx"),legacy=read("app/api/pos/pos118-checkout/route.ts");
 for(const s of ["isPos118TakeawayTarget(scope)","pos118RecoveryKey(scope)","requireTenantFeature","loadPosRuntimeDevicePolicyForSession","pos118_create_direct_food_order_v1","pos118_recover_direct_food_create_v1","pos118_confirm_manual_transfer_v1","pos118_cancel_direct_food_order_v1","if(!paid.duplicate_request)after","paymentMethod:\"bank_transfer\"","p_session:s.id","private, no-store"])assert.ok(api.includes(s),s);
 assert.doesNotMatch(api,/\.insert\(|\.update\(|\.delete\(/);
 assert.match(server,/POS118_DIRECT_FOOD_CANDIDATE_ENABLED==="true"/);
 assert.match(legacy,/\(request.action==="create"\|\|request.action==="replace"\)&&\s*\(pos118DirectFoodCandidateEnabled\(\)\|\|\(await readPos118TakeawayCatalog\(s.id\)\)===null\)/);
 assert.match(legacy,/pos118_cash_pay_for_order_v1/);
 assert.match(legacy,/pos118_recover_legacy_order_v1/);
 assert.match(ui,/save\(pending\);/);assert.match(ui,/manager_pin:pin/);assert.doesNotMatch(ui,/sessionStorage\.setItem\([^\n]*pin/i);
 assert.match(ui,/directFoodCandidate\?"direct_create":"create"/);
 assert.match(ui,/transferSatang!==recovery.total_satang/);
});

test("definitely rejected transfer persists a correction-only state and reuses original funds",()=>{
 const rejected={kind:"transfer_reference_rejected",request:terms};
 assert.deepEqual(parseRecovery(JSON.parse(JSON.stringify(rejected))),rejected);
 assert.throws(()=>correctRejectedTransfer(terms,id(7),"TEST-1234",true));
 assert.throws(()=>correctRejectedTransfer(terms,id(5),"CORRECT123",true));
 assert.throws(()=>correctRejectedTransfer(terms,id(7),"CORRECT123",false));
 assert.deepEqual(correctRejectedTransfer(terms,id(7)," correct-123 ",true),{...terms,request_id:id(7),reference_no:"CORRECT123"});
 const ui=readFileSync(new URL("../../apps/backoffice-web/src/components/pos-preview/pos118-takeaway-checkout.tsx",import.meta.url),"utf8");
 assert.match(ui,/body\?\.error\?\.code==="pos118_transfer_reference_used"/);
 assert.match(ui,/save\(\{kind:"transfer_reference_rejected",request:pending.request\}\)/);
 assert.match(ui,/correctRejectedTransfer\(recovery.request,crypto.randomUUID\(\),transferRef,transferChecked\)/);
});

test("direct-mode historical create and replacement recover only via authenticated read-only RPC",()=>{
 const legacy=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/pos118-checkout/route.ts",import.meta.url),"utf8");
 const gate=legacy.slice(legacy.indexOf('if((request.action==="create"||request.action==="replace")&&'),legacy.indexOf('let orderType:'));
 assert.match(gate,/pos118_recover_legacy_order_v1/);
 assert.doesNotMatch(gate,/pos118_create_order_v1|pos118_replace_unpaid_takeaway_v1/);
 assert.match(gate,/if\(!parsed.duplicate_request\)/);
 assert.match(gate,/original_order_id:request.order_id/);
 const ui=readFileSync(new URL("../../apps/backoffice-web/src/components/pos-preview/pos118-takeaway-checkout.tsx",import.meta.url),"utf8");
 assert.match(ui,/canRevise&&!directFoodCandidate&&!directReady/);
});

test("unsupported catalog routes pending legacy and direct creates to existing read-only RPCs, never new writes",()=>{
 const read=p=>readFileSync(new URL("../../apps/backoffice-web/src/"+p,import.meta.url),"utf8");
 const direct=read("app/api/pos/pos118-direct-food/route.ts"),legacy=read("app/api/pos/pos118-checkout/route.ts");
 assert.match(direct,/const allowCreate=enabled&&[^;]+\(await readPos118TakeawayCatalog\(s.id\)\)!==null;/);
 assert.match(direct,/db.rpc\(allowCreate\?"pos118_create_direct_food_order_v1":"pos118_recover_direct_food_create_v1"/);
 assert.match(direct,/if\(!allowCreate&&!parsed.duplicate_request\)/);
 assert.ok(direct.indexOf('if(auth.tenantId!==s.tenant_id')<direct.indexOf('await readPos118TakeawayCatalog(s.id)'));
 assert.ok(legacy.indexOf('if(auth.tenantId!==s.tenant_id')<legacy.indexOf('await readPos118TakeawayCatalog(s.id)'));
 assert.match(legacy,/\(request.action==="create"\|\|request.action==="replace"\)&&\s*\(pos118DirectFoodCandidateEnabled\(\)\|\|\(await readPos118TakeawayCatalog\(s.id\)\)===null\)/);
 assert.match(legacy,/pos118_catalog_recovery_pending/);
});
