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
 async function run({a=agent,d=printer,routes=[route],s=session,u=auth,error=null}={}){
   const seen={};
   const db={from(name){const filters=[];seen[name]=filters;return {select(){return this},eq(key,value){filters.push([key,value]);return this},async maybeSingle(){return {data:name==="print_agents"?a:d,error}}}}};
   const resolve=async args=>{assert.deepEqual(args,{auth:u,purpose:"payment_slip",runtimeDeviceCode:"POS-118",legacyRole:"receipt"});seen.route=true;return routes};
   const fn=new Function("getSupabaseServiceClient","resolvePrinterRoutes","isPos118PrintScope","POS118_DEVICE_ID","POS118_PRINT_PROFILE_IDS",code+";return getReadyPos118VerifiedNoticeRoute;")(()=>db,resolve,v=>v.tenant_id===tenant&&v.branch_id===branch&&v.device_code==="POS-118",device,["other",profileId]);
   const result=await fn(u,s);
   if(s===session&&u===auth){
      assert.deepEqual(seen.print_agents,[["id",agentId],["tenant_id",tenant],["branch_id",branch],["device_id",device],["device_code","POS-118"],["status","active"]]);
      assert.deepEqual(seen.printer_devices,[["id",printerDevice],["tenant_id",tenant],["branch_id",branch],["printer_profile_id",profileId],["runtime_device_code","POS-118"],["is_active",true]]);
      assert.equal(seen.route,true);
   } else assert.deepEqual(seen,{});
   return result;
 }
 assert.equal(await run(),route);
 for(const s of [{...session,device_id:"other"},{...session,tenant_id:"foreign"},{...session,branch_id:"foreign"},{...session,device_code:"POS-119"},{...session,status:"inactive"},{...session,shift_id:null},{...session,role:"accountant"}]) assert.equal(await run({s}),null);
 for(const u of [{...auth,userId:"foreign"},{...auth,branchRole:"manager"},{...auth,branchId:"foreign"}]) assert.equal(await run({u}),null);
 for(const a of [null,{...agent,metadata:{...agent.metadata,app_version_code:58}},{...agent,metadata:{...agent.metadata,app_version_code:60}},{...agent,metadata:{...agent.metadata,qa55_receipt_ready:false}},{...agent,last_seen_at:new Date(Date.now()-121000).toISOString()}]) assert.equal(await run({a}),null);
 for(const d of [null,{...printer,is_active:false},{...printer,status:"disconnected"},{...printer,runtime_device_code:"POS-119"}]) assert.equal(await run({d}),null);
 for(const routes of [[],[route,route],[{...route,copies:2}],[{...route,source:"legacy"}],[{...route,purpose:"receipt"}],[{...route,printer:{...route.printer,enabled:false}}], ...[{qa61_verified_payment_notice_enabled:false},{qa60_cutter_calibrated:undefined},{cut_command_variant:"unknown"},{auto_cut:false},{bluetooth_address:"AB:0A:8B:7E:2E:6D"},{assigned_agent_id:[agentId,"foreign"]}].map(patch=>[{...route,printer:{...route.printer,metadata:{...meta,...patch}}}])]) assert.equal(await run({routes}),null);
 await assert.rejects(run({error:{message:"fixture"}}),/pos118_notice_readiness_lookup_failed/);
});
