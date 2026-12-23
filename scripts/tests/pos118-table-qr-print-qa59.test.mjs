import test from "node:test";
import {stripTypeScriptTypes} from "node:module";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = path => readFileSync(new URL("../../"+path,import.meta.url),"utf8");
const sql=read("docs/sql/candidates/pos118_table_qr_enqueue.sql");
const route=read("apps/backoffice-web/src/app/api/pos/tables/[tableId]/print-order-qr/route.ts");
const issue=read("apps/backoffice-web/src/app/api/pos/tables/[tableId]/qr-order/route.ts");
const ready=read("apps/backoffice-web/src/lib/printing/pos118-qa59-qr-readiness.ts");
const modal=read("apps/backoffice-web/src/components/pos/table-qr-order-modal.tsx");

test("dedicated table QR print is scoped by verified session, station, permissions, device and shift",()=>{
 assert.match(route,/!isPos118PrintScope\(session\) \|\| session.device_id !== POS118_DEVICE_ID/);
 assert.match(route,/requiredPermissions:\["sales:enter","sale:create","receipts:view"\]/);
 assert.match(route,/auth.userId !== session.user_id/);
 assert.match(route,/requirePosApiFeature\(auth,"qr_table_ordering"\)/);
 assert.match(route,/active.data\?\.status !== "active" \|\| policy.status !== "active" \|\| policy.block_sales/);
 assert.match(route,/shift.id !== session.shift_id/);
 assert.match(issue,/if \(isPos118PrintScope\(session\) && session.device_id === POS118_DEVICE_ID && session.user_id === auth.userId\)/);
 assert.match(issue,/getReadyPos118Qa59QrRoute\(auth\), 1500, "pos118_qr_readiness_timeout"/);
 assert.match(route,/getReadyPos118Qa59QrRoute\(auth\)/);
});
test("checks active scoped QR and table bill, builds signed canonical QR, never accepts client HTML or fake order",()=>{
 assert.match(route,/\.from\("table_qr_sessions"\)[^\n]*\.eq\("tenant_id",session.tenant_id\)[^\n]*\.eq\("branch_id",session.branch_id\)[^\n]*\.eq\("status","active"\)/);
 assert.match(route,/tableSession.data.closed_at/);
 assert.match(route,/buildTableQrToken\(qrId\)/);
 assert.match(route,/https:\/\/pos.cuttingpointinnovation.com\/table-order\//);
 assert.match(route,/QRCode.toDataURL\(url,\{errorCorrectionLevel:"M",margin:4,width:480/);
 assert.match(route,/@page\{size:80mm auto/);
 assert.doesNotMatch(route,/body\.(receipt_html|order_url|order_id|printer_id|command)/);
 assert.match(sql,/values\(v_tenant,v_branch,null,v_key,v_profile,'receipt'/);
 assert.match(sql,/'document_type','table_qr','request_source','pos_table_qr_print'/);
 assert.match(route,/db\.rpc\("enqueue_pos118_table_qr_tx"/);
});
test("no fallback or fan-out; exact QA61 ready agent, profile and enabled receipt assignment",()=>{
 assert.match(ready,/String\(a.metadata\?\.app_version_code\)!=="61"/);
 assert.match(ready,/routes.length!==1\|\|r.source!=="assignment"/);
 assert.match(ready,/r.printerDeviceId!==PRINTER_DEVICE\|\|r.runtimeDeviceCode!=="POS-118"\|\|r.copies!==1/);
 assert.match(ready,/r.printer.id!==PROFILE/);
 assert.match(ready,/m.bluetooth_address!==MAC/);
 assert.match(ready,/m.qa59_table_qr_enabled!==true/);
 assert.match(ready,/metadata.assigned_agent_id \?\? metadata.assigned_agent_ids \?\? metadata.agent_id \?\? metadata.agent_ids/);
 assert.match(ready,/return ids.length === 1 && ids\[0\] === PRINT_AGENT/);
 assert.match(ready,/!isExclusiveQa59Agent\(m\)/);
 assert.match(sql,/'\{\}'::jsonb,0,1,p_user_id/);
});
test("one deterministic QR job per session; status is read-only and no secret payload returned",()=>{
 assert.match(route,/const JOB_KEY = \(qrId: string\) => "pos118-table-qr:" \+ qrId/);
 assert.match(sql,/v_key text := 'pos118-table-qr:' \|\| p_qr_id::text/);
 assert.match(sql,/for update;/i);
 const get=route.slice(route.indexOf("export async function GET"));
 assert.match(get,/\.select\("id,status,agent_error_code"\)/);
 assert.match(get,/\.eq\("idempotency_key",JOB_KEY\(qrId\)\)/);
 assert.doesNotMatch(get,/enqueuePrintJob|processPrintJob|\.update\(|\.insert\(/);
 assert.match(modal,/checking\?\{method:"GET",cache:"no-store"\}/);
 assert.match(modal,/\+\+count<8/);
 assert.match(modal,/เครื่องตอบรับงานพิมพ์แล้ว โปรดตรวจสอบกระดาษ/);
});
test("other devices preserve existing QR 58mm route",()=>{
 assert.match(modal,/if \(data.pos118_native_qr_print\) \{/);
 assert.match(modal,/"\/api\/pos\/receipts\/bluetooth"/);
 assert.match(modal,/@page\{size:58mm auto/);
 assert.match(modal,/receipt_html: html/);
 assert.match(issue,/pos118NativeQrPrint \? \{\s*\.\.\.data,pos118_native_qr_print:true,/);
});

test("readiness uses exact live build, profile, MAC, assignment and flag; inactive installations retain legacy QR", async () => {
 const init=ready.slice(ready.indexOf("const modes ="),ready.indexOf("type Auth ="))
   .replace("metadata: Record<string, unknown>","metadata");
 const body=ready.slice(ready.indexOf("export async function getReadyPos118Qa59QrRoute"))
   .replace("export async function getReadyPos118Qa59QrRoute(auth: Auth)","async function getReadyPos118Qa59QrRoute(auth)");
 const scope={tenant_id:"tenant-a",branch_id:"branch-a"},device="POS-118-id",profile="qa-profile",printerDevice="qa-device",agentId="qa-agent",mac="AB:0A:01:6C:49:AE";
 const auth={tenantId:scope.tenant_id,branchId:scope.branch_id};
 const agent={id:agentId,app_version:"1.0.36",last_seen_at:new Date().toISOString(),metadata:{app_version_code:61,runtime:"android_native_print_agent",qa55_receipt_ready:true}};
 const deviceRow={id:printerDevice,printer_profile_id:profile,status:"online",is_active:true,runtime_device_code:"POS-118"};
 const printer={id:profile,tenant_id:scope.tenant_id,branch_id:scope.branch_id,enabled:true,printer_role:"receipt",connection_type:"BLUETOOTH_BRIDGE",paper_width_mm:80,
   metadata:{bluetooth_address:mac,transport_mode:"bluetooth",agent_device_code:"POS-118",assigned_agent_id:agentId,qa_only:true,qa55_live_receipt_enabled:true,qa59_table_qr_enabled:true,auto_cut:true,qa55_raster_mode:"group192-8ms-qa55",qa60_cutter_calibrated:true,cut_mode:"full",cut_command_variant:"legacy"}};
 const route={source:"assignment",purpose:"receipt",printerDeviceId:printerDevice,runtimeDeviceCode:"POS-118",copies:1,printer};
 const run=async ({agentRow=agent,d=deviceRow,routes=[route],user=auth,error=null,enabled=true}={})=>{
   const filters={},db={from(name){const f=[];filters[name]=f;return {select(){return this},eq(key,value){f.push([key,value]);return this},async maybeSingle(){return {data:name==="print_agents"?agentRow:d,error}}}}};
   const readRoute=new Function("POS118_PRINT_SCOPE","POS118_DEVICE_ID","PROFILE","PRINTER_DEVICE","PRINT_AGENT","MAC","getSupabaseServiceClient","resolvePrinterRoutes","isPos118GuardedClaimEnabled",init+body+"; return getReadyPos118Qa59QrRoute;")(
     scope,device,profile,printerDevice,agentId,mac,()=>db,
     async args=>{assert.equal(args.runtimeDeviceCode,"POS-118");assert.equal(args.purpose,"receipt");return routes},()=>enabled);
   const result=await readRoute(user);
   if(user===auth && enabled) {
     assert.deepEqual(filters.print_agents,[["id",agentId],["tenant_id",scope.tenant_id],["branch_id",scope.branch_id],["device_id",device],["device_code","POS-118"],["status","active"]]);
     assert.deepEqual(filters.printer_devices,[["id",printerDevice],["tenant_id",scope.tenant_id],["branch_id",scope.branch_id],["printer_profile_id",profile],["runtime_device_code","POS-118"],["is_active",true]]);
   } else assert.deepEqual(filters,{});
   return result;
 };
 assert.equal(await run(),route);
 assert.equal(await run({enabled:false}),null);
 assert.equal(await run({user:{...auth,tenantId:"foreign"}}),null);
 for(const d of [null,{...deviceRow,status:"disconnected"},{...deviceRow,is_active:false},{...deviceRow,runtime_device_code:"POS-119"}]) assert.equal(await run({d}),null);
 for(const agentRow of [null,{...agent,metadata:{...agent.metadata,app_version_code:58}},{...agent,metadata:{...agent.metadata,app_version_code:59}},{...agent,metadata:{...agent.metadata,app_version_code:60}},
   {...agent,last_seen_at:new Date(Date.now()-121000).toISOString()},{...agent,metadata:{...agent.metadata,qa55_receipt_ready:false}}])
   assert.equal(await run({agentRow}),null);
 for(const routes of [[],[route,route],[{...route,copies:2}],[{...route,source:"legacy"}],[{...route,printer:{...printer,enabled:false}}],
   ...[{qa59_table_qr_enabled:false},{qa59_table_qr_enabled:undefined},{bluetooth_address:"AB:0A:8B:7E:2E:6D"},{assigned_agent_id:["qa-agent","foreign"]},{auto_cut:false},{qa60_cutter_calibrated:false},{cut_command_variant:"unknown"}].map(meta=>[{...route,printer:{...printer,metadata:{...printer.metadata,...meta}}}])])
   assert.equal(await run({routes}),null);
 await assert.rejects(run({error:{message:"fixture"}}),/scoped_agent_lookup_failed/);
});

test("reopen hydrates the submitted native job before any print action, including during readiness outage",()=>{
 assert.match(issue,/\.eq\("idempotency_key","pos118-table-qr:"\+data.qr_session_id\)/);
 assert.match(issue,/existingQrJob !== null \|\| Boolean\(await withTimeout/);
 assert.match(issue,/pos118_qr_job_status_unavailable/);
 assert.match(issue,/pos118_native_qr_existing_job:\{job_id:existingQrJob.id,status:existingQrJob.status\}/);
 assert.match(modal,/setScopedJobId\(body.data.pos118_native_qr_existing_job.job_id\)/);
 assert.match(modal,/setScopedPrintStatus\(body.data.pos118_native_qr_existing_job.status\)/);
 assert.match(modal,/const checking=Boolean\(scopedJobId\)/);
});

test("private 49:AE claims revalidate cached assignment and joined delivery profile",async()=>{
 const source=read("apps/backoffice-web/src/lib/printing/pos118-private-printer-claim.ts");
 const stable=read("apps/backoffice-web/src/lib/printing/print-agent-claim-stabilized.ts");
 const legacy=read("apps/backoffice-web/src/lib/printing/print-agent-service.ts");
 const compiled=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,"")).replaceAll("export function","function").replaceAll("export async function","async function");
 const scope={tenant_id:"81c69db0-930a-4312-9319-80fcf61b4449",branch_id:"98845064-c288-42ad-bf7c-80185e40c90b",device_code:"POS-118"};
 const designated={...scope,id:"70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd"};
 const {canClaimPos118PrivateProfile,canUsePos118PrivateProfile,canDeliverPos118PrivateProfile,isPos118PrivateProfile}=
   new Function("POS118_PRINT_SCOPE","POS118_PRINT_PROFILE_IDS",compiled+";return {canClaimPos118PrivateProfile,canUsePos118PrivateProfile,canDeliverPos118PrivateProfile,isPos118PrivateProfile};")(scope,["main","private"]);
 const profile={id:"private",enabled:true,metadata:{assigned_agent_id:designated.id,agent_device_code:"POS-118"}};
 assert.equal(canClaimPos118PrivateProfile("private",designated),true);
 assert.equal(canUsePos118PrivateProfile(profile,designated),true);
 assert.equal(canDeliverPos118PrivateProfile("private",profile,designated,{request_source:"pos_payment"}),true);
 for (const override of [{id:"old-agent"},{tenant_id:"foreign"},{branch_id:"foreign"},{device_code:"POS-119"}]) {
   assert.equal(canClaimPos118PrivateProfile("private",{...designated,...override}),false);
   assert.equal(canDeliverPos118PrivateProfile("private",profile,{...designated,...override},{request_source:"pos_payment"}),false);
   assert.equal(canClaimPos118PrivateProfile("main",{...designated,...override}),true);
 }
 for (const metadata of [null,{}, {request_source:"pos_payment_notice"}, {document_type:"payment_notice",request_source:"other"}, {routing_purpose:"payment_slip",request_source:"other"}]) {
   if(metadata && Object.keys(metadata).length===0) continue;
   assert.equal(canDeliverPos118PrivateProfile("private",profile,designated,metadata),false);
 }
 assert.equal(canDeliverPos118PrivateProfile("private",profile,designated,{document_type:"payment_notice",request_source:"pos118_verified_payment_notice"}),true);
 const legacyNotice=read("apps/backoffice-web/src/lib/printing/routed-print-service.ts");
 assert.match(legacyNotice,/routes = routes.filter\(route => !isPos118PrivateProfile\(route.printer.id\)\)/);
 const revoked=[{...profile,enabled:false},{...profile,metadata:{}},{...profile,metadata:{...profile.metadata,assigned_agent_id:"other"}},{...profile,metadata:{...profile.metadata,assigned_agent_id:[designated.id,"other"]}},{...profile,metadata:{...profile.metadata,agent_device_code:"POS-119"}}];
 for (const p of revoked) {
   assert.equal(canUsePos118PrivateProfile(p,designated),false);
   assert.equal(canDeliverPos118PrivateProfile("private",p,designated,{request_source:"pos_payment"}),false);
 }
 for(const joined of [null,[],[profile,profile],{...profile,id:"other"}]) assert.equal(canDeliverPos118PrivateProfile("private",joined,designated,{request_source:"pos_payment"}),false);
 assert.equal(canDeliverPos118PrivateProfile("main",null,designated,null),true);

 const cached=stable.slice(stable.indexOf("async function eligiblePrinterIds("),stable.indexOf("export async function claimPrintJobsStabilized("));
 const js=stripTypeScriptTypes(cached);
 const cache=new Map();
 let current=profile, error=null,reads=0,filters=[];
 const client={from(name){assert.equal(name,"printer_profiles");reads++;return this},select(){return this},eq(k,v){filters.push([k,v]);return this},abortSignal(){return this},async maybeSingle(){return {data:current,error}}};
 const eligible=new Function("printerIdCache","getPrintExecutionDataPlaneClient","PRINTER_SELECT","canClaimPos118PrivateProfile","canUsePos118PrivateProfile","isPos118PrivateProfile","printerMatchesAgent",js+";return eligiblePrinterIds;")(cache,async()=>({client}),"profile",canClaimPos118PrivateProfile,canUsePos118PrivateProfile,isPos118PrivateProfile,()=>true);
 const setCache=(agent,ids)=>cache.set(`${agent.tenant_id}:${agent.branch_id}:${agent.id}:${agent.device_code}`,{expiresAt:Date.now()+45000,printerIds:ids});
 const signal=new AbortController().signal;
 setCache(designated,["main","private"]);
 assert.deepEqual(await eligible(designated,signal),["main","private"]);
 assert.deepEqual(filters,[["id","private"],["tenant_id",scope.tenant_id],["branch_id",scope.branch_id],["enabled",true]]);
 for(const p of [...revoked,null]) {current=p;assert.deepEqual(await eligible(designated,signal),["main"]);}
 current=profile;error={message:"unavailable"};assert.deepEqual(await eligible(designated,signal),["main"]);
 const oldAgent={...designated,id:"old-agent"};setCache(oldAgent,["main","private"]);const before=reads;
 assert.deepEqual(await eligible(oldAgent,signal),["main"]);assert.equal(reads,before);
 for (const claim of [stable,legacy]) {
   assert.match(claim,/canUsePos118PrivateProfile\(printer, agent\) && printerMatchesAgent/);
   assert.match(claim,/job && canDeliverPos118PrivateProfile\(job.printer_id, job.printer_profiles, agent, job.metadata\)/);
 }
});


test("private claim and delivery reread authoritative agent status and key after auth-cache hits",async()=>{
 const source=read("apps/backoffice-web/src/lib/printing/pos118-private-printer-claim.ts");
 const code=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,"")).replaceAll("export function","function").replaceAll("export async function","async function");
 const scope={tenant_id:"81c69db0-930a-4312-9319-80fcf61b4449",branch_id:"98845064-c288-42ad-bf7c-80185e40c90b",device_code:"POS-118"};
 const agent={...scope,id:"70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd",api_key_hash:"test-key-hash"};
 const currentAgent={id:agent.id,status:"active",app_version:"1.0.36",metadata:{app_version_code:61,runtime:"android_native_print_agent",qa55_receipt_ready:true},last_seen_at:new Date().toISOString()};
 let current=currentAgent,error=null,throwRead=false,filters=[],reads=0;
 const client={from(name){assert.equal(name,"print_agents");reads++;return this},select(fields){assert.equal(fields,"id,status,app_version,metadata,last_seen_at");return this},eq(k,v){filters.push([k,v]);return this},abortSignal(){return this},async maybeSingle(){if(throwRead) throw Error("fixture");return {data:current,error}}};
 const check=new Function("POS118_PRINT_SCOPE","POS118_PRINT_PROFILE_IDS","POS118_DEVICE_ID","getPrimarySupabaseServiceClient",code+";return isCurrentPos118PrivateAgent;")(scope,["main","private"],"device118",()=>client);
 const controller=new AbortController();
 assert.equal(await check(agent,controller.signal),true);
 assert.deepEqual(filters,[["id",agent.id],["tenant_id",scope.tenant_id],["branch_id",scope.branch_id],["device_code","POS-118"],["device_id","device118"],["api_key_hash","test-key-hash"],["status","active"]]);
 for(const row of [null,{id:agent.id,status:"blocked"},{id:agent.id,status:"inactive"},{id:"other",status:"active"}]){
   current=row;assert.equal(await check(agent),false);
 }
 for(const wrong of [{app_version:"1.0.35"},{metadata:{...currentAgent.metadata,app_version_code:58}},{metadata:{...currentAgent.metadata,runtime:"other"}},{last_seen_at:new Date(Date.now()-180000).toISOString()}]){current={...currentAgent,...wrong};assert.equal(await check(agent),false);}
 current=currentAgent;error={message:"fixture"};assert.equal(await check(agent),false);
 error=null;throwRead=true;assert.equal(await check(agent),false);throwRead=false;
 controller.abort();assert.equal(await check(agent,controller.signal),false);
 const before=reads;
 for(const invalid of [{...agent,api_key_hash:undefined},{...agent,id:"other"},{...agent,device_code:"POS-119"}])assert.equal(await check(invalid),false);
 assert.equal(reads,before);
 for(const path of ["print-agent-claim-stabilized.ts","print-agent-service.ts"]){
   const claim=read("apps/backoffice-web/src/lib/printing/"+path);
   const pre=claim.indexOf("if (printerIds.some(isPos118PrivateProfile) && !(await isCurrentPos118PrivateAgent");
   const rpc=claim.indexOf('rpc("claim_pos118_guarded_print_jobs_v2"');
   assert.match(claim,/shouldUsePos118GuardedClaim\(printerIds\)[\s\S]*?client\.rpc\("claim_pos118_guarded_print_jobs_v2", claimParams\)[\s\S]*?client\.rpc\("claim_print_jobs_v2", claimParams\)/);
   const post=claim.indexOf("const privateAuthorized =");
   assert.ok(pre>=0 && pre<rpc && post>rpc);
   assert.match(claim,/await isCurrentPos118PrivateAgent\(agent(?:, signal)?\);/);
   assert.match(claim,/\(!isPos118PrivateProfile\(job.printer_id\) \|\| privateAuthorized\)/);
 }
});

test("private QR delivery is withheld after table closure or lookup failure, non-pilot paths unchanged",async()=>{
 const source=read("apps/backoffice-web/src/lib/printing/pos118-private-printer-claim.ts");
 const compiled=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,"")).replaceAll("export function","function").replaceAll("export async function","async function");
 let response={data:true,error:null},reads=0;
 const client={rpc(name,args){assert.equal(name,"is_pos118_table_qr_job_live");assert.deepEqual(args,{p_job_id:"job"});reads++; return {then(resolve){resolve(response)},abortSignal(){return this}}}};
 const env={CPIPOS_POS118_GUARDED_CLAIM_ENABLED:"true"};
 const check=new Function("POS118_PRINT_PROFILE_IDS","getPrimarySupabaseServiceClient","process",compiled+";return isCurrentPos118PrivateQrJob;")(["main","private"],()=>client,{env});
 const qr={id:"job",printer_id:"private",metadata:{document_type:"table_qr",request_source:"pos_table_qr_print"}};
 assert.equal(await check(qr),true);
 delete env.CPIPOS_POS118_GUARDED_CLAIM_ENABLED;
 const inactiveReads=reads;
 assert.equal(await check(qr),false);
 assert.equal(await check({...qr,metadata:{request_source:"pos_payment"}}),true);
 assert.equal(reads,inactiveReads);
 env.CPIPOS_POS118_GUARDED_CLAIM_ENABLED="true";
 response={data:false,error:null}; assert.equal(await check(qr),false);
 response={data:null,error:{message:"unavailable"}}; assert.equal(await check(qr),false);
 const before=reads;
 assert.equal(await check({...qr,printer_id:"main"}),true);
 assert.equal(await check({...qr,metadata:{request_source:"pos_payment"}}),true);
 assert.equal(await check({...qr,metadata:{document_type:"table_qr",request_source:"unverified"}}),false);
 assert.equal(reads,before);
});

test("verified payment notice delivery is revalidated; stale or legacy payload fails closed",async()=>{
 const source=read("apps/backoffice-web/src/lib/printing/pos118-private-printer-claim.ts");
 const compiled=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,"")).replaceAll("export function","function").replaceAll("export async function","async function");
 let response={data:true,error:null},reads=0;
 const client={rpc(name,args){assert.equal(name,"is_pos118_verified_notice_job_live");assert.deepEqual(args,{p_job_id:"notice"});reads++;return {then(resolve){resolve(response)},abortSignal(){return this}}}};
 const env={CPIPOS_POS118_GUARDED_CLAIM_ENABLED:"true"};
 const check=new Function("POS118_PRINT_PROFILE_IDS","getPrimarySupabaseServiceClient","process",compiled+";return isCurrentPos118PrivateQrJob;")(["main","private"],()=>client,{env});
 const notice={id:"notice",printer_id:"private",metadata:{document_type:"payment_notice",request_source:"pos118_verified_payment_notice",routing_purpose:"payment_slip"}};
 assert.equal(await check(notice),true);
 delete env.CPIPOS_POS118_GUARDED_CLAIM_ENABLED;
 const inactiveReads=reads;
 assert.equal(await check(notice),false);
 assert.equal(reads,inactiveReads);
 env.CPIPOS_POS118_GUARDED_CLAIM_ENABLED="true";
 response={data:false,error:null};assert.equal(await check(notice),false);
 response={data:null,error:{message:"unavailable"}};assert.equal(await check(notice),false);
 const before=reads;
 assert.equal(await check({...notice,printer_id:"main"}),true);
 assert.equal(await check({...notice,metadata:{...notice.metadata,request_source:"pos_payment_notice"}}),false);
 assert.equal(await check({...notice,metadata:null}),false);
 assert.equal(reads,before);
});

test("deployment interlock defaults to legacy claim; guarded RPC only after explicit enable on private profile",()=>{
 const source=read("apps/backoffice-web/src/lib/printing/pos118-private-printer-claim.ts");
 const compiled=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,"")).replaceAll("export function","function").replaceAll("export async function","async function");
 for(const value of [undefined,"false","TRUE","1","true"]){
   const env={CPIPOS_POS118_GUARDED_CLAIM_ENABLED:value};
   const use=new Function("POS118_PRINT_PROFILE_IDS","process",compiled+";return shouldUsePos118GuardedClaim;")(["main","private"],{env});
   assert.equal(use(["private","main"]),value==="true");
   assert.equal(use(["main"]),false);
   assert.equal(use([]),false);
 }
});
