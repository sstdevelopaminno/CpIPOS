import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import vm from "node:vm";
import {POS118_INGREDIENT_PRICE_SCOPE as target} from "../../apps/backoffice-web/src/lib/pos118/ingredient-price-scope.ts";
import {isPos118ProviderTargetScope,hasPos118CandidateOrderMarker} from "../../apps/backoffice-web/src/lib/pos118/provider-order-policy.ts";

const read=p=>readFileSync(new URL("../../apps/backoffice-web/src/"+p,import.meta.url),"utf8");
const qrPath="app/api/pos/payments/inet/qr/route.ts",callbackPath="app/api/payments/inet/callback/route.ts",cashPath="app/api/pos/pos118-checkout/route.ts";
const slipPath="app/api/pos/payments/slip-verify/route.ts";
const noticePath="app/api/pos/payment-notice/route.ts";
const marker={pos118_order_v1:{lines:[]}};
const baseOrder={id:"fixture-order",order_no:"SYNTH",status:"queued",total_amount:25,shift_id:"fixture-shift",order_type:"takeaway"};
const baseIntent={id:"fixture-intent",tenant_id:target.tenant_id,branch_id:target.branch_id,order_id:baseOrder.id,provider_order_id:"fixture-provider",merchant_id:"fixture-merchant",amount:25,status:"pending",request_group_id:"fixture-group",created_by:"fixture-user"};
const ok=data=>Response.json({data,error:null});
const fail=(code,message,status)=>Response.json({data:null,error:{code,message}},{status});
function route(path,stubs){
 const source=read(path).replace(/^import[\s\S]*?;\r?\n/gm,"").replace(/^export async function POST/m,"async function POST").replace(/^export const runtime/m,"const runtime");
 const code=stripTypeScriptTypes(source);
 return vm.runInNewContext(code+"\nPOST",{Response,Request,URL,File,Buffer,TextDecoder,crypto:globalThis.crypto,ok,fail,target,POS118_INGREDIENT_PRICE_SCOPE:target,isPos118ProviderTargetScope,hasPos118CandidateOrderMarker,...stubs});
}
function database(handler){
 const calls=[];
 const db={from(table){
   const op={table,kind:"select",filters:[]};
   const execute=()=>{calls.push(op);return Promise.resolve(handler(op));};
   const q={select(fields){op.fields=fields;return q},eq(k,v){op.filters.push([k,v]);return q},is(k,v){op.filters.push([k,v]);return q},
    or(value){op.or=value;return q},limit(n){op.limit=n;return q},insert(value){op.kind="insert";op.value=value;return q},update(value){op.kind="update";op.value=value;return q},
    maybeSingle:execute,single:execute,then(resolve,reject){return execute().then(resolve,reject)}};
   return q;
  }};
 return {db,calls};
}
const request=(path,body,headers={})=>new Request("https://fixture.invalid/"+path,{method:"POST",headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(body)});
const data=(value)=>({data:value,error:null});

test("candidate marker is immutable target evidence; ordinary orders and other scope stay separate",()=>{
 assert.equal(isPos118ProviderTargetScope(target.tenant_id,target.branch_id,target),true);
 assert.equal(isPos118ProviderTargetScope("other",target.branch_id,target),false);
 assert.equal(isPos118ProviderTargetScope(target.tenant_id,"other",target),false);
 assert.equal(hasPos118CandidateOrderMarker(marker),true);
 assert.equal(hasPos118CandidateOrderMarker({pos118_order_v1:null}),true);
 for(const value of [null,undefined,[],{},Object.create(marker),{pos118_order_v10:true}])assert.equal(hasPos118CandidateOrderMarker(value),false);
});

async function createQr({tenant=target.tenant_id,branch=target.branch_id,metadata=marker,existing=true,queryError=null}={}){
 let providerCalls=0;
 const {db,calls}=database(op=>{
  if(op.table==="orders")return queryError?{data:null,error:{message:"fixture unavailable"}}:data({...baseOrder,metadata});
  if(op.table==="shifts")return data({id:baseOrder.shift_id});
  if(op.table==="pos_payment_provider_settings")return data({id:"setting",environment:"uat",merchant_id:"fixture-merchant",is_active:true});
  if(op.table==="pos_payment_intents"){
   if(op.kind==="insert")return data({id:baseIntent.id});
   if(op.kind==="update")return data(null);
   return data(existing?{id:baseIntent.id,provider_order_id:"fixture-provider",amount:25,status:"pending",qr_code:"SYNTH-QR"}:null);
  }
  throw Error("unexpected "+op.table);
 });
 const session={...target,tenant_id:tenant,branch_id:branch,device_id:"other-terminal",device_code:"POS-119"};
 const post=route(qrPath,{requirePosSession:async()=>({session}),assertPos118LegacySalesWriteAllowed:s=>assert.equal(s.device_code,"POS-119"),
  requirePermission:()=>{},loadPosRuntimeDevicePolicyForSession:async()=>({block_sales:false}),getPosApiAuthContext:async()=>({tenantId:tenant,branchId:branch,userId:"fixture-user"}),
  hasBranchFeatureSafe:async()=>true,getTenantPosCurrencyCode:async()=>"THB",getSupabaseServiceClient:()=>db,
  resolveInetNopsEnvironment:()=>"uat",resolveInetNopsMerchantId:()=>"fixture-merchant",allowsInetNopsUatWithoutMerchantId:()=>false,
  createInetNopsQrPayment:async()=>{providerCalls++;return {qrCode:"SYNTH-NEW-QR",rawCreateResponse:{}}},appendAuditLog:()=>{},pos118LegacySalesFenceResponse:()=>null});
 const response=await post(request(qrPath,{order_id:baseOrder.id}));
 return {status:response.status,body:await response.json(),calls,providerCalls};
}
test("actual QR route rejects same-branch other-device candidate before existing QR lookup, INSERT or provider call",async()=>{
 const r=await createQr();assert.equal(r.status,409);assert.equal(r.body.error.code,"pos118_provider_reconciliation_required");
 assert.equal(r.providerCalls,0);assert.equal(r.calls.length,1);assert.equal(r.calls[0].table,"orders");
 assert.deepEqual(r.calls[0].filters,[["tenant_id",target.tenant_id],["branch_id",target.branch_id],["id",baseOrder.id]]);
 assert.ok(r.calls[0].fields.endsWith(",metadata"));
 const bad=await createQr({queryError:true});assert.equal(bad.status,500);assert.equal(bad.providerCalls,0);assert.equal(bad.calls.length,1);
});
test("actual normal QR workflow still returns existing and creates fresh synthetic QR for other scopes",async()=>{
 for(const opts of [{metadata:{}},{tenant:"other-tenant"},{branch:"other-branch"}]){
  const r=await createQr({...opts,existing:true});assert.equal(r.status,200);assert.equal(r.body.data.qr_code,"SYNTH-QR");assert.equal(r.providerCalls,0);
  const fresh=await createQr({...opts,existing:false});assert.equal(fresh.status,200);assert.equal(fresh.body.data.qr_code,"SYNTH-NEW-QR");assert.equal(fresh.providerCalls,1);assert.ok(fresh.calls.some(x=>x.table==="pos_payment_intents"&&x.kind==="insert"));
  if(opts.tenant||opts.branch)assert.ok(!fresh.calls[0].fields.includes("metadata"));
 }
});

async function callback({intent=baseIntent,metadata=marker,code=0,lookupError=false,merchant="fixture-merchant"}={}){
 let finalized=0;
 const {db,calls}=database(op=>{
  if(op.table==="pos_payment_callback_logs")return data({id:"fixture-log"});
  if(op.table==="pos_payment_intents"){
   if(op.kind==="select")return data(intent);
   if(op.kind==="update")return data(op.value.failed_reason?.startsWith("inet_callback_processing:")?intent:{id:intent.id});
  }
  if(op.table==="orders")return lookupError?{data:null,error:{message:"fixture unavailable"}}:data({id:intent.order_id,metadata});
  throw Error("unexpected "+op.table);
 });
 const post=route(callbackPath,{getSupabaseServiceClient:()=>db,allowsInetNopsUatWithoutMerchantId:()=>false,appendAuditLog:()=>{},
  checkRwLegacyWriteFence:async()=>null,finalizePosPayment:async()=>{finalized++;return {ok:true}}});
 const resp=await post(request(callbackPath,{event:"payment_status_change",merchant_id:merchant,detail:{order_id:intent.provider_order_id,receive_amount:25,response_code:code,payment_reference_id:"fixture-ref"}}));
 return {status:resp.status,body:await resp.json(),calls,finalized};
}
test("actual callback preserves qualified candidate intent and evidence without claiming, failing or finalizing",async()=>{
 for(const code of [0,1]){
  const r=await callback({code});assert.equal(r.status,503);assert.equal(r.body.error.code,"pos118_provider_reconciliation_required");assert.equal(r.finalized,0);
  assert.ok(!r.calls.some(x=>x.table==="pos_payment_intents"&&x.kind!=="select"));
  assert.ok(r.calls.some(x=>x.table==="pos_payment_callback_logs"&&x.kind==="update"&&x.value.error_message==="pos118_provider_reconciliation_required"));
  assert.deepEqual(r.calls.find(x=>x.table==="orders").filters,[["tenant_id",target.tenant_id],["branch_id",target.branch_id],["id",baseIntent.order_id]]);
 }
 const lookup=await callback({lookupError:true});assert.equal(lookup.status,503);assert.equal(lookup.finalized,0);assert.ok(!lookup.calls.some(x=>x.table==="pos_payment_intents"&&x.kind!=="select"));
 const badMerchant=await callback({merchant:"wrong"});assert.equal(badMerchant.body.data.status,"validation_failed");assert.ok(!badMerchant.calls.some(x=>x.table==="orders"));
});
test("actual callback leaves same-branch normal, other tenant/branch and already-paid paths unchanged",async()=>{
 for(const opts of [{metadata:{}},{intent:{...baseIntent,tenant_id:"other-tenant"}},{intent:{...baseIntent,branch_id:"other-branch"}}]){
  const r=await callback(opts);assert.equal(r.status,200);assert.equal(r.body.data.status,"processed");assert.equal(r.finalized,1);
  assert.ok(r.calls.some(x=>x.table==="pos_payment_intents"&&x.kind==="update"&&x.value.status==="paid"));
  if(opts.intent)assert.ok(!r.calls.some(x=>x.table==="orders"));
 }
 const paid=await callback({intent:{...baseIntent,status:"paid"}});assert.equal(paid.body.data.status,"duplicate");assert.equal(paid.finalized,0);assert.ok(!paid.calls.some(x=>x.table==="orders"));
});

async function cash({intent=true,status="queued",proof=false,lookupError=false,verification=null,verificationError=false,notice=null,noticeError=false}={}){
 const {db,calls}=database(op=>{
  if(op.table==="orders")return data({...baseOrder,status,metadata:marker});
  if(op.table==="pos_payment_intents")return lookupError?{data:null,error:{message:"fixture unavailable"}}:data(intent?{id:"fixture-intent"}:null);
  if(op.table==="transfer_payment_verifications")return verificationError?{data:null,error:{message:"fixture unavailable"}}:data(verification?{id:"fixture-slip",verification_status:verification}:null);
  if(op.table==="print_jobs")return noticeError?{data:null,error:{message:"fixture unavailable"}}:data(notice?{id:"fixture-notice",status:notice}:null);
  if(op.table==="payments")return data(proof?{id:"committed-cash"}:null);
  throw Error("unexpected "+op.table);
 });
 const rpcs=[];db.rpc=async(name,args)=>{rpcs.push([name,args]);return {error:{message:"synthetic_stop_before_write"}}};
 const session={...target,id:"fixture-session",shift_id:baseOrder.shift_id,user_id:"fixture-user",role:"staff"};
 const env=Object.fromEntries(["POS118_EXCLUSIVE_TAKEAWAY_ENABLED","POS118_ORDER_TX_ENABLED","POS118_CASHIER_QUOTE_ENABLED","POS118_INGREDIENT_CHOICES_ENABLED"].map(k=>[k,"true"]));
 const post=route(cashPath,{process:{env},getSupabaseServiceClient:()=>db,requirePosSession:async()=>({session,user:{is_active:true}}),
  requirePermission:()=>{},requireTenantFeature:async()=>{},checkRwLegacyWriteFence:async()=>null,loadPosRuntimeDevicePolicyForSession:async()=>({block_sales:false}),
  getPosApiAuthContext:async()=>({tenantId:target.tenant_id,branchId:target.branch_id,userId:"fixture-user"}),
  pos118RecoveryKey:()=>"fixture-recovery",pos118DirectFoodCandidateEnabled:()=>true,parseCheckoutRequest:x=>x,
  getCurrentLanguage:async()=>"th",PosGuardError:class extends Error{}});
 const resp=await post(request(cashPath,{action:"cash",order_id:baseOrder.id,request_id:"fixture-request",paid_satang:2500,cash_received_satang:2500},{"Origin":"https://fixture.invalid","X-POS118-Recovery-Key":"fixture-recovery"}));
 return {status:resp.status,body:await resp.json(),calls,rpcs};
}
test("actual candidate cash endpoint refuses any provider intent or unreadable evidence before payment RPC",async()=>{
 for(const opts of [{},{status:"completed"},{lookupError:true}]){
  const r=await cash(opts);assert.equal(r.status,opts.lookupError?503:409);assert.equal(r.rpcs.length,0);
  assert.deepEqual(r.calls.find(x=>x.table==="pos_payment_intents").filters,[["tenant_id",target.tenant_id],["branch_id",target.branch_id],["order_id",baseOrder.id]]);
 }
 const ordinary=await cash({intent:false});assert.equal(ordinary.rpcs.length,1);assert.equal(ordinary.rpcs[0][0],"pos118_cash_pay_for_order_v1");
 const replay=await cash({status:"completed",proof:true});assert.equal(replay.rpcs.length,1);
 assert.ok(replay.calls.find(x=>x.table==="payments").filters.some(x=>x[0]==="request_group_id"&&x[1]==="pos118-cash:fixture-request"));
 assert.ok(read("components/pos-preview/pos118-takeaway-checkout.tsx").includes('body?.error?.code==="pos118_provider_reconciliation_required"'));
});

async function slip({tenant=target.tenant_id,branch=target.branch_id,metadata=marker,missing=false,lookupError=false,ocrError=false}={}){
 const orderId="f1d090da-7a98-4a7e-bc2a-4f7ac67a43b2";
 let ocrCalls=0,auditCalls=0;
 const {db,calls}=database(op=>{
  if(op.table==="orders")return lookupError?{data:null,error:{message:"fixture unavailable"}}:data(missing?null:{id:orderId,metadata});
  if(op.table==="transfer_payment_verifications"&&op.kind==="insert")return data({id:"fixture-slip"});
  throw Error("unexpected "+op.table);
 });
 const post=route(slipPath,{getSupabaseServiceClient:()=>db,getPosApiAuthContext:async opts=>{
  assert.equal(opts.legacySalesWrite,true);assert.equal(opts.requireBranchScope,true);assert.equal(opts.requiredPermission,"sale:create");
  return {tenantId:tenant,branchId:branch,userId:"fixture-user",deviceCode:"POS-119"};
 },readEnv:k=>k==="OPENAI_API_KEY"?"synthetic-not-a-key":undefined,fetch:async()=>{
  ocrCalls++;if(ocrError)throw Error("synthetic OCR failure");
  return Response.json({output_text:JSON.stringify({payer_name:"Fixture",payee_name:"Fixture",amount:25,transfer_datetime:"2026-01-01T00:00:00Z",transaction_id:"SYNTH-1",reference_no:"SYNTH-2",confidence:0.99})});
 },appendAuditLog:()=>{auditCalls++},pos118LegacySalesFenceResponse:()=>null});
 const form=new FormData();form.set("order_id",orderId);form.set("expected_amount","25");form.set("expected_payee_name","Fixture");form.set("slip_image",new File(["synthetic not a customer slip"],"fixture.png",{type:"image/png"}));
 const resp=await post(new Request("https://fixture.invalid/"+slipPath,{method:"POST",body:form}));
 return {status:resp.status,body:await resp.json(),calls,ocrCalls,auditCalls,orderId};
}
test("actual slip route refuses candidate target from another terminal before OCR or verification insert, even if flags change",async()=>{
 const r=await slip();assert.equal(r.status,409);assert.equal(r.body.error.code,"pos118_provider_reconciliation_required");
 assert.equal(r.ocrCalls,0);assert.equal(r.auditCalls,0);assert.equal(r.calls.length,1);
 assert.deepEqual(r.calls[0].filters,[["tenant_id",target.tenant_id],["branch_id",target.branch_id],["id",r.orderId]]);
 for(const opts of [{lookupError:true},{missing:true},{metadata:{pos118_order_v1:null}}]){
  const blocked=await slip(opts);assert.equal(blocked.status,opts.metadata?409:503);assert.equal(blocked.ocrCalls,0);assert.equal(blocked.calls.length,1);
 }
});
test("actual normal slip verification remains unchanged for ordinary target-branch and other-branch/tenant orders",async()=>{
 for(const opts of [{metadata:{}},{tenant:"other-tenant"},{branch:"other-branch"}]){
  for(const ocrError of [false,true]){
   const r=await slip({...opts,ocrError});assert.equal(r.status,200);assert.equal(r.ocrCalls,1);assert.equal(r.auditCalls,1);
   const insert=r.calls.find(x=>x.table==="transfer_payment_verifications");assert.equal(insert.kind,"insert");assert.equal(insert.value.verification_status,ocrError?"error":"passed");
   if(opts.tenant||opts.branch)assert.ok(!r.calls.some(x=>x.table==="orders"));
  }
 }
});
test("cash preflight refuses every historical slip status and unreadable verification, with exact committed cash replay only",async()=>{
 for(const verification of ["passed","failed","error"]){
  const r=await cash({intent:false,verification});assert.equal(r.status,409);assert.equal(r.body.error.code,"pos118_provider_reconciliation_required");assert.equal(r.rpcs.length,0);
  assert.deepEqual(r.calls.find(x=>x.table==="transfer_payment_verifications").filters,[["tenant_id",target.tenant_id],["branch_id",target.branch_id],["order_id",baseOrder.id]]);
 }
 const unavailable=await cash({intent:false,verificationError:true});assert.equal(unavailable.status,503);assert.equal(unavailable.rpcs.length,0);
 const notProven=await cash({intent:false,verification:"passed",status:"completed"});assert.equal(notProven.status,409);assert.equal(notProven.rpcs.length,0);
 const replay=await cash({intent:false,verification:"passed",status:"completed",proof:true});assert.equal(replay.rpcs.length,1);
 const both=await cash({intent:true,verification:"passed"});assert.equal(both.status,409);assert.equal(both.rpcs.length,0);
});

async function paymentNotice({tenant=target.tenant_id,branch=target.branch_id,metadata=marker,missing=false,lookupError=false,qr=true}={}){
 const orderId="f1d090da-7a98-4a7e-bc2a-4f7ac67a43b2";
 let queued=0;
 const {db,calls}=database(op=>{
  if(op.table==="orders")return lookupError?{data:null,error:{message:"fixture unavailable"}}:data(missing?null:{id:orderId,metadata});
  throw Error("unexpected "+op.table);
 });
 const post=route(noticePath,{getSupabaseServiceClient:()=>db,requirePosSession:async()=>({session:{...target,tenant_id:tenant,branch_id:branch,device_id:"other-terminal",device_code:"POS-119",role:"staff",user_id:"fixture-user"}}),
  assertPos118LegacySalesWriteAllowed:s=>assert.equal(s.device_code,"POS-119"),filterBillingDocumentItems:x=>x,
  queueRoutedPaymentNotice:async()=>{queued++;return [{id:"synthetic-job"}]},pos118LegacySalesFenceResponse:()=>null});
 const resp=await post(request(noticePath,{order_id:orderId,order_no:"SYNTH-1",total_amount:25,items:[{name:"Fixture",quantity:1,unit_price:25,line_total:25}],qr_data_uri:qr?"data:image/png;base64,QUJD":null,account_label:"fixture-account"}));
 return {status:resp.status,body:await resp.json(),calls,queued,orderId};
}
test("actual generic payment-notice route refuses candidate target before any queue including client QR or account-label only",async()=>{
 for(const qr of [true,false]){
  const r=await paymentNotice({qr});assert.equal(r.status,409);assert.equal(r.body.error.code,"pos118_provider_reconciliation_required");assert.equal(r.queued,0);assert.equal(r.calls.length,1);
  assert.deepEqual(r.calls[0].filters,[["tenant_id",target.tenant_id],["branch_id",target.branch_id],["id",r.orderId]]);
 }
 for(const opts of [{lookupError:true},{missing:true},{metadata:{pos118_order_v1:null}}]){
  const r=await paymentNotice(opts);assert.equal(r.status,opts.metadata?409:503);assert.equal(r.queued,0);assert.equal(r.calls.length,1);
 }
});
test("ordinary payment notices retain behavior with no new order lookup outside HUA 002",async()=>{
 for(const opts of [{metadata:{}},{tenant:"other-tenant"},{branch:"other-branch"}]){
  const r=await paymentNotice(opts);assert.equal(r.status,200);assert.equal(r.queued,1);assert.equal(r.body.data.print_jobs_queued,1);
  if(opts.tenant||opts.branch)assert.equal(r.calls.length,0);
 }
});
test("cash refuses historical payment notices of any print status and lookup errors; only exact completed replay remains",async()=>{
 for(const notice of ["pending","failed","printed"]){
  const r=await cash({intent:false,notice});assert.equal(r.status,409);assert.equal(r.body.error.code,"pos118_provider_reconciliation_required");assert.equal(r.rpcs.length,0);
  const query=r.calls.find(x=>x.table==="print_jobs");assert.deepEqual(query.filters,[["tenant_id",target.tenant_id],["branch_id",target.branch_id],["order_id",baseOrder.id]]);
  assert.equal(query.or,"metadata->>document_type.eq.payment_notice,payload_json->>document_type.eq.payment_notice,metadata->>request_source.eq.pos_payment_notice");assert.equal(query.limit,1);
 }
 const unavailable=await cash({intent:false,noticeError:true});assert.equal(unavailable.status,503);assert.equal(unavailable.rpcs.length,0);
 const noProof=await cash({intent:false,notice:"failed",status:"completed"});assert.equal(noProof.status,409);assert.equal(noProof.rpcs.length,0);
 const replay=await cash({intent:false,notice:"printed",status:"completed",proof:true});assert.equal(replay.rpcs.length,1);
});
