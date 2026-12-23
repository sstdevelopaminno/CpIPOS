import test from "node:test";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import assert from "node:assert/strict";
import { activePos118NoticeLineQuery, canonicalPos118Notice, POS118_NOTICE_ITEM_LIMIT } from "../../apps/backoffice-web/src/lib/printing/pos118-verified-payment-notice.ts";

const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const context={tenantId:id(1),branchId:id(2),shiftId:id(3),orderId:id(4)};
const order={id:id(4),tenant_id:id(1),branch_id:id(2),shift_id:id(3),order_no:"TEST-001",
  status:"queued",total_amount:"90.00",grand_total:"100.00",paid_total:"0.00",
  discount_amount:"5.00",tax_total:"0.00",payment_completed_at:null,table_id:id(5),
  created_at:"2026-01-01T00:00:00Z",updated_at:"2026-01-01T00:01:00Z"};
const item={id:id(6),tenant_id:id(1),branch_id:id(2),order_id:id(4),name:"ก๋วยเตี๋ยวน้ำใส",
 quantity:2,unit_price:"50.00",line_total:"100.00",notes:null};
const base={context,order,items:[item],tableLabel:"10",hasPaymentRecord:false};
const denied=input=>assert.throws(()=>canonicalPos118Notice(input),/pos118_notice_snapshot_invalid/);
test("canonical notice uses stored grand total and Thai items; contains no client payment QR or payment mutation",()=>{
 const result=canonicalPos118Notice({...base,qrDataUri:"untrusted",total_amount:1,accountLabel:"untrusted"});
 assert.equal(result.order.total_amount,100);
 assert.equal(result.items[0].name,item.name);
 assert.equal(result.items[0].lineTotal,100);
 assert.equal(result.qrDataUri,null);
 assert.equal(result.accountLabel,null);
 assert.deepEqual(result.metadata,{document_type:"payment_notice",request_source:"pos118_verified_payment_notice",payment_status:"pending",paper_width_mm:80,payload_format:"payment_notice_html_v1"});
 assert.equal(result.idempotencyKey,canonicalPos118Notice(base).idempotencyKey);
});
test("wrong scope, order, or shift rejects",()=>{
 for(const [key,value] of [["tenant_id",id(7)],["branch_id",id(7)],["id",id(7)],["shift_id",id(7)]]) denied({...base,order:{...order,[key]:value}});
 denied({...base,context:{...context,shiftId:"invalid"}});
 for(const key of ["tenant_id","branch_id","order_id"]) denied({...base,items:[{...item,[key]:id(7)}]});
});
test("completed, cancelled, partial, pending/unknown payment records never produce a notice",()=>{
 for(const status of ["completed","cancelled","unknown"]) denied({...base,order:{...order,status}});
 denied({...base,order:{...order,payment_completed_at:order.updated_at}});
 denied({...base,order:{...order,paid_total:1}});
 denied({...base,hasPaymentRecord:true});
});
test("invalid, zero, or fractional satang monetary values reject; no coercion from blanks",()=>{
 for(const grand_total of ["",null,0,"0.001",-1,Infinity,"NaN"]){
  if(grand_total===null) continue;
  denied({...base,order:{...order,grand_total}});
 }
 assert.equal(canonicalPos118Notice({...base,order:{...order,grand_total:null}}).order.total_amount,90);
 for(const unit_price of [null,"",-1,"2.001",NaN]) denied({...base,items:[{...item,unit_price}]});
 denied({...base,items:[{...item,quantity:0}]});
});
test("retained cancelled and inactive lines are excluded before the limit; active and legacy lines remain",()=>{
 const active={...item,metadata:{bill_line_state:"active"}};
 const legacy={...item,id:id(7),metadata:{}};
 const history=Array.from({length:POS118_NOTICE_ITEM_LIMIT+1},(_,i)=>({...item,id:id(100+i),quantity:0,line_total:0,metadata:{bill_line_state:"cancelled"}}));
 const cancelledPositive={...item,id:id(999),metadata:{bill_line_state:"cancelled"}};
 const inactive={...item,id:id(998),quantity:0,metadata:{}};
 const rows=[...history,cancelledPositive,inactive,active,legacy];
 const calls=[];
 const query={
  rows,
  gt(column,value){ calls.push(["gt",column,value]); this.rows=this.rows.filter(row=>Number(row[column])>value); return this; },
  or(filters){ calls.push(["or",filters]); this.rows=this.rows.filter(row=>row.metadata.bill_line_state==null||row.metadata.bill_line_state!=="cancelled"); return this; }
 };
 const filtered=activePos118NoticeLineQuery(query).rows.slice(0,POS118_NOTICE_ITEM_LIMIT+1);
 assert.deepEqual(calls,[["gt","quantity",0],["or","metadata->>bill_line_state.is.null,metadata->>bill_line_state.neq.cancelled"]]);
 assert.deepEqual(filtered,[active,legacy]);
 assert.equal(canonicalPos118Notice({...base,items:filtered}).items.length,2);
});
test("empty, duplicate, oversized, or source-mismatched item sets reject",()=>{
 denied({...base,items:[]});
 denied({...base,items:[item,item]});
 denied({...base,items:Array.from({length:POS118_NOTICE_ITEM_LIMIT+1},(_,i)=>({...item,id:id(10+i)}))});
 denied({...base,items:[{...item,name:""}]});
});
test("table label and persisted version must be trusted and present",()=>{
 denied({...base,tableLabel:null});
 denied({...base,order:{...order,table_id:null}});
 denied({...base,order:{...order,updated_at:"unknown"}});
 assert.equal(canonicalPos118Notice({...base,order:{...order,table_id:null},tableLabel:null}).order.table_label,null);
});

test("unmounted source has exact authenticated station, shift and tenant/branch/order read fences",async()=>{
 const {readFile}=await import("node:fs/promises");
 const source=await readFile(new URL("../../apps/backoffice-web/src/lib/printing/pos118-verified-payment-notice-source.ts",import.meta.url),"utf8");
 assert.match(source,/await requirePosSession\(\)/);
 assert.match(source,/!isPos118PrintScope\(session\)/);
 assert.match(source,/session\.device_id!==POS118_DEVICE_ID/);
 assert.match(source,/requiredPermissions:\["sales:enter","sale:create","receipts:view"\]/);
 assert.match(source,/bound\("branch_devices"\)\.eq\("id",POS118_DEVICE_ID\)\.eq\("device_code","POS-118"\)/);
 assert.match(source,/bound\("shifts"\)\.eq\("id",session\.shift_id\)\.eq\("device_code","POS-118"\)/);
 assert.match(source,/\.eq\("shift_id",session\.shift_id!\)\.eq\("id",orderId\)/);
 assert.match(source,/\.from\("order_items"\)[\s\S]+?\.eq\("tenant_id",session\.tenant_id\)\.eq\("branch_id",session\.branch_id\)\.eq\("order_id",orderId\)/);
 assert.match(source,/\.from\("payments"\)\.select\("id"\)\.eq\("tenant_id",session\.tenant_id\)\.eq\("branch_id",session\.branch_id\)\.eq\("order_id",orderId\)\.limit\(1\)/);
 assert.match(source,/activePos118NoticeLineQuery\(db\.from\("order_items"\)[\s\S]+?\.order\("created_at"\)\.order\("id"\)\.limit\(POS118_NOTICE_ITEM_LIMIT\+1\)/);
 assert.match(source,/readOrder\(\)\.eq\("updated_at",order\.updated_at\)/);
 assert.doesNotMatch(source,/\.(?:insert|update|upsert|delete|rpc)\(|enqueuePrintJob|processPrintJob/);
});

test("private QA61 notice readiness accepts only live, calibrated exact payment-slip assignment; never legacy fallback",async()=>{
 const source=readFileSync(new URL("../../apps/backoffice-web/src/lib/printing/pos118-verified-payment-notice-readiness.ts",import.meta.url),"utf8");
 const code=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,"")).replaceAll("export async function","async function");
 const tenant="81c69db0-930a-4312-9319-80fcf61b4449",branch="98845064-c288-42ad-bf7c-80185e40c90b",device="03af6b52-18e3-4a55-a480-8d10ba51d354",agentId="70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd",profileId="02ee72c8-083f-4c6c-a101-2acddd6b5a5a",printerDevice="b9833c1f-9c4d-4563-9f55-bd8122e4831a";
 const session={tenant_id:tenant,branch_id:branch,device_id:device,device_code:"POS-118",status:"active",shift_id:"shift",role:"staff",user_id:"user"};
 const auth={tenantId:tenant,branchId:branch,userId:"user",branchRole:"staff"};
 const agent={id:agentId,app_version:"1.0.36",last_seen_at:new Date().toISOString(),metadata:{app_version_code:61,runtime:"android_native_print_agent",qa55_receipt_ready:true}};
 const printer={id:printerDevice,printer_profile_id:profileId,status:"online",is_active:true,runtime_device_code:"POS-118"};
 const meta={bluetooth_address:"AB:0A:01:6C:49:AE",transport_mode:"bluetooth",agent_device_code:"POS-118",assigned_agent_id:agentId,qa_only:true,qa55_live_receipt_enabled:true,qa61_verified_payment_notice_enabled:true,auto_cut:true,qa55_raster_mode:"group192-8ms-qa55",qa60_cutter_calibrated:true,cut_mode:"full",cut_command_variant:"legacy"};
 const route={source:"assignment",purpose:"payment_slip",printerDeviceId:printerDevice,runtimeDeviceCode:"POS-118",copies:1,printer:{id:profileId,tenant_id:tenant,branch_id:branch,enabled:true,printer_role:"receipt",connection_type:"BLUETOOTH_BRIDGE",paper_width_mm:80,metadata:meta}};
 async function run({a=agent,d=printer,routes=[route],s=session,u=auth,error=null,enabled=true}={}){
   const seen={};
   const db={from(name){const filters=[];seen[name]=filters;return {select(){return this},eq(key,value){filters.push([key,value]);return this},async maybeSingle(){return {data:name==="print_agents"?a:d,error}}}}};
   const resolve=async args=>{assert.deepEqual(args,{auth:u,purpose:"payment_slip",runtimeDeviceCode:"POS-118",legacyRole:"receipt"});seen.route=true;return routes};
   const fn=new Function("getSupabaseServiceClient","resolvePrinterRoutes","isPos118PrintScope","POS118_DEVICE_ID","POS118_PRINT_PROFILE_IDS","isPos118GuardedClaimEnabled",code+";return getReadyPos118VerifiedNoticeRoute;")(()=>db,resolve,v=>v.tenant_id===tenant&&v.branch_id===branch&&v.device_code==="POS-118",device,["other",profileId],()=>enabled);
   const result=await fn(u,s);
   if(s===session&&u===auth&&enabled){
      assert.deepEqual(seen.print_agents,[["id",agentId],["tenant_id",tenant],["branch_id",branch],["device_id",device],["device_code","POS-118"],["status","active"]]);
      assert.deepEqual(seen.printer_devices,[["id",printerDevice],["tenant_id",tenant],["branch_id",branch],["printer_profile_id",profileId],["runtime_device_code","POS-118"],["is_active",true]]);
      assert.equal(seen.route,true);
   } else assert.deepEqual(seen,{});
   return result;
 }
 assert.equal(await run(),route);
 assert.equal(await run({enabled:false}),null);
 for(const s of [{...session,device_id:"other"},{...session,tenant_id:"foreign"},{...session,branch_id:"foreign"},{...session,device_code:"POS-119"},{...session,status:"inactive"},{...session,shift_id:null},{...session,role:"accountant"}]) assert.equal(await run({s}),null);
 for(const u of [{...auth,userId:"foreign"},{...auth,branchRole:"manager"},{...auth,branchId:"foreign"}]) assert.equal(await run({u}),null);
 for(const a of [null,{...agent,metadata:{...agent.metadata,app_version_code:58}},{...agent,metadata:{...agent.metadata,app_version_code:60}},{...agent,metadata:{...agent.metadata,qa55_receipt_ready:false}},{...agent,last_seen_at:new Date(Date.now()-121000).toISOString()}]) assert.equal(await run({a}),null);
 for(const d of [null,{...printer,is_active:false},{...printer,status:"disconnected"},{...printer,runtime_device_code:"POS-119"}]) assert.equal(await run({d}),null);
 for(const routes of [[],[route,route],[{...route,copies:2}],[{...route,source:"legacy"}],[{...route,purpose:"receipt"}],[{...route,printer:{...route.printer,enabled:false}}], ...[{qa61_verified_payment_notice_enabled:false},{qa60_cutter_calibrated:undefined},{cut_command_variant:"unknown"},{auto_cut:false},{bluetooth_address:"AB:0A:8B:7E:2E:6D"},{assigned_agent_id:[agentId,"foreign"]}].map(patch=>[{...route,printer:{...route.printer,metadata:{...meta,...patch}}}])]) assert.equal(await run({routes}),null);
 await assert.rejects(run({error:{message:"fixture"}}),/pos118_notice_readiness_lookup_failed/);
});


test("server-owned POS-118 PromptPay QR binds the unpaid total to one configured branch account",async()=>{
 const source=readFileSync(new URL("../../apps/backoffice-web/src/lib/printing/pos118-verified-notice-qr.ts",import.meta.url),"utf8");
 const code=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,"")).replaceAll("export async function","async function").replaceAll("export function","function");
 const session={tenant_id:"tenant",branch_id:"branch",device_code:"POS-118",device_id:"device",role:"staff",user_id:"user",shift_id:"shift",status:"active"};
 const auth={tenantId:"tenant",branchId:"branch",branchRole:"staff",userId:"user"};
 const snapshot={order:{id:id(4),total_amount:100.25},orderVersion:"2026-01-01T00:00:00Z",qrDataUri:"caller",accountLabel:"caller"};
 // Synthetic proxy only; no real account, scan, or payment.
 const account={id:id(1),tenant_id:"tenant",branch_id:"branch",account_name:"TEST",promptpay_phone:"0890000000",
   promptpay_payload:"https://promptpay.io/0890000000",qr_mode:"promptpay_link",applies_to_all_branches:false,is_active:true,updated_at:"2026-01-01T00:00:00Z"};
 const UUID=/^[0-9a-f-]{36}$/;
 let rows=[account],error=null,currency="THB",seen=[],render=[];
 const db={from(name){seen.push(name);return this},select(){return this},eq(k,v){seen.push([k,v]);return this},limit(n){seen.push(["limit",n]);return this},async returns(){return {data:rows,error}}};
 const f=new Function("QRCode","getSupabaseServiceClient","getTenantPosCurrencyCode","isPos118PrintScope","POS118_DEVICE_ID","POS118_UUID",
  code+";return {pos118NoticeCrc,buildPos118NoticePromptPayPayload,verifiedPos118NoticeAccount,loadPos118VerifiedNoticeQr};")(
  {async toDataURL(payload,opts){render.push([payload,opts]);return "data:image/png;base64,TESTONLY";}},()=>db,async ()=>currency,
  s=>s.tenant_id==="tenant"&&s.branch_id==="branch"&&s.device_code==="POS-118","device",UUID);
 assert.equal(f.pos118NoticeCrc("123456789"),"29B1");
 // Validate the transmitted fields and independently compute CRC using Python's
 // CRC-16/CCITT reference value for this synthetic payload.
 const payload=f.buildPos118NoticePromptPayPayload("0890000000",100.25);
 assert.equal(payload.slice(0,-4),"00020101021229370016A0000006770101110113006689000000053037645406100.255802TH6304");
 assert.equal(payload.slice(-4),"CA86");
 assert.deepEqual(await f.loadPos118VerifiedNoticeQr(auth,session,snapshot),{accountId:account.id,accountVersion:account.updated_at,
   accountLabel:"TEST",promptPayLabel:"พร้อมเพย์",qrDataUri:"data:image/png;base64,TESTONLY",orderId:snapshot.order.id,orderVersion:snapshot.orderVersion});
 assert.deepEqual(seen,["tenant_payment_accounts",["tenant_id","tenant"],["branch_id","branch"],["is_active",true],["limit",2]]);
 assert.deepEqual(render,[[payload,{errorCorrectionLevel:"M",margin:4,width:480}]]);
 for(const input of [[],[account,account],...[{tenant_id:"foreign"},{branch_id:"foreign"},{promptpay_payload:"https://promptpay.io/0890000001"},
   {promptpay_payload:"https://example.com/0890000000"},{promptpay_phone:"1234567890"},{qr_mode:"qr_image"},{is_active:false},
   {applies_to_all_branches:true},{account_name:""},{updated_at:"bad"}].map(patch=>[{...account,...patch}])]){
   rows=input;await assert.rejects(f.loadPos118VerifiedNoticeQr(auth,session,snapshot),/pos118_notice_payment_account_unverified/);
 }
 rows=[account];currency="LAK";await assert.rejects(f.loadPos118VerifiedNoticeQr(auth,session,snapshot),/pos118_notice_payment_account_unverified/);
 currency="THB";error={message:"fixture"};await assert.rejects(f.loadPos118VerifiedNoticeQr(auth,session,snapshot),/pos118_notice_payment_account_unverified/);
 error=null;seen.length=0;
 await assert.rejects(f.loadPos118VerifiedNoticeQr({...auth,branchId:"foreign"},session,snapshot),/pos118_notice_payment_account_unverified/);
 assert.deepEqual(seen,[]);
 for(const amount of [0,-1,1.001,NaN,Infinity,1e15])assert.throws(()=>f.buildPos118NoticePromptPayPayload("0890000000",amount),/pos118_notice_payment_account_unverified/);
 assert.doesNotMatch(source,/\bfetch\(|\.(?:insert|update|upsert|delete|rpc)\(/);
});

test("payment notice dispatch is dormant before explicit activation, scoped, status-only after submission, and atomic",async()=>{
 const path="../../apps/backoffice-web/src/lib/printing/pos118-verified-notice-queue.ts";
 const source=readFileSync(new URL(path,import.meta.url),"utf8");
 // Transform mode handles the TypeScript error class parameter properties.
 const code=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,""),{mode:"transform"})
   .replaceAll("export async function","async function").replaceAll("export class","class");
 const s={id:id(10),tenant_id:id(1),branch_id:id(2),device_id:id(3),device_code:"POS-118",role:"staff",user_id:id(9),shift_id:id(11),status:"active"};
 const scope={session:s,branch:{name:"TEST BRANCH"},tenant:{name:"TEST STORE"},user:{full_name:"TEST SELLER"}};
 const auth={tenantId:s.tenant_id,branchId:s.branch_id,userId:s.user_id,branchRole:s.role};
 const snapshot={order:{id:id(4),order_no:"TEST-001",total_amount:100.25,discount_amount:0,tax_amount:0,table_label:null,created_at:"2026-01-01T00:00:00Z"},
   tableId:null,orderVersion:"2026-01-01T00:00:00Z",items:[{name:"TEST",quantity:1,unitPrice:100.25,lineTotal:100.25}],
   rawItems:[{id:id(6),name:"TEST",quantity:1,unit_price:100.25,line_total:100.25,notes:null}]};
 const qr={orderId:id(4),orderVersion:snapshot.orderVersion,accountId:id(12),accountVersion:"2026-01-01T00:00:00Z",
   accountLabel:"TEST ACCOUNT",promptPayLabel:"TEST",qrDataUri:"data:image/png;base64,FIXTURE"};
 let enabled=false,prior=[],route={},policy={status:"active",block_sales:false},rpcError=null,resultReused=false,called=[],rendered=[],authValue=auth;
 const db={from(name){called.push(["from",name]);return {select(){return this},eq(){return this},in(){return this},
  async maybeSingle(){return {data:{id:id(7),metadata:{qa61_verified_payment_notice_enabled:enabled}},error:null}},
  async limit(){return {data:prior,error:null}}}},async rpc(name,args){called.push(["rpc",name,args]);return {data:[{job_id:id(13),job_status:"pending",reused:resultReused}],error:rpcError}}};
 const fn=new Function("getPosApiAuthContext","requirePosApiFeature","loadPosRuntimeDevicePolicyForSession","getSupabaseServiceClient",
 "loadReceiptStoreProfile","renderPaymentNoticeHtml","isPos118PrintScope","POS118_DEVICE_ID","POS118_PRINT_PROFILE_IDS","POS118_UUID",
 "POS118_NOTICE_SOURCE","loadPos118VerifiedPaymentNotice","getReadyPos118VerifiedNoticeRoute","loadPos118VerifiedNoticeQr",
  code+";return maybeQueuePos118VerifiedNotice;")(
  async()=>authValue,async()=>{},async()=>policy,()=>db,async()=>null,
  input=>{rendered.push(input);return "SERVER HTML";},ss=>ss.tenant_id===s.tenant_id&&ss.branch_id===s.branch_id&&ss.device_code==="POS-118",s.device_id,[id(8),id(7)],/^[0-9a-f-]{36}$/,
  "pos118_verified_payment_notice",async (order,session)=>{called.push(["snapshot",order,session]);return snapshot;},
  async()=>route,async()=>qr);
 assert.equal(await fn({...scope,session:{...s,tenant_id:"other"}},id(4)),null);assert.deepEqual(called,[]);
 assert.equal(await fn(scope,id(4)),null);assert.ok(!called.some(c=>c[0]==="rpc"));
 called=[];enabled=true;
 const queued=await fn(scope,id(4));
 assert.deepEqual(queued,{queued:true,print_jobs_queued:1,new_jobs_queued:1,job_ids:[id(13)],reused:false});
 assert.deepEqual(called.find(c=>c[0]==="snapshot"),["snapshot",id(4),s.id]);
 const rpc=called.find(c=>c[0]==="rpc");
 assert.equal(rpc[1],"enqueue_pos118_verified_notice_tx");
 assert.deepEqual(rpc[2],{p_session_id:s.id,p_user_id:s.user_id,p_shift_id:s.shift_id,p_order_id:id(4),
   p_order_version:snapshot.orderVersion,p_order_no:"TEST-001",p_amount:100.25,p_discount:0,p_tax:0,p_table_id:null,
   p_table_label:null,p_items_snapshot:snapshot.rawItems,p_account_id:qr.accountId,p_account_version:qr.accountVersion,p_payload_html:"SERVER HTML"});
 assert.equal(rendered[0].totalAmount,100.25);assert.equal(rendered[0].qrDataUri,qr.qrDataUri);
 called=[];enabled=false;prior=[{id:id(13),metadata:{request_source:"pos118_verified_payment_notice"}}];resultReused=true;
 assert.equal((await fn(scope,id(4))).new_jobs_queued,0);
 assert.equal(called.find(c=>c[0]==="rpc")[2].p_order_version,null);
 assert.ok(!called.some(c=>c[0]==="snapshot"));
 enabled=true;prior=[{id:id(13),metadata:{request_source:"pos_payment_notice"}}];called=[];
 assert.equal((await fn(scope,id(4))).reused,true);assert.ok(!called.some(c=>c[0]==="snapshot"));
 prior=[];route=null;called=[];await assert.rejects(fn(scope,id(4)),/pos118_notice_printer_unavailable/);assert.ok(!called.some(c=>c[0]==="rpc"));
 route={};rpcError={message:"internal secret failure"};await assert.rejects(fn(scope,id(4)),/pos118_notice_enqueue_unavailable/);
 rpcError=null;authValue={...auth,branchId:"foreign"};await assert.rejects(fn(scope,id(4)),/pos118_notice_scope_denied/);
 const endpoint=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/payment-notice/route.ts",import.meta.url),"utf8");
 assert.match(endpoint,/maybeQueuePos118VerifiedNotice\(scope,clean\(body.order_id\)\)/);
 assert.ok(endpoint.indexOf("maybeQueuePos118VerifiedNotice(scope")<endpoint.indexOf("validQrDataUri(qrDataUri)"));
 const status=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/checkout-print-status/route.ts",import.meta.url),"utf8");
 assert.match(status,/\["pos_payment_notice","pos118_verified_payment_notice"\]/);
 assert.doesNotMatch(source,/\.(?:insert|update|delete|upsert)\(|processPrintJob\(/);
});
