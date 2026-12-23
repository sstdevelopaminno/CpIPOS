import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as pos118PrintScope from "../../apps/backoffice-web/src/lib/printing/pos118-checkout-print-status.ts";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const root = "apps/backoffice-web/src/";
const tenant = "81c69db0-930a-4312-9319-80fcf61b4449";
const branch = "98845064-c288-42ad-bf7c-80185e40c90b";
const device = "03af6b52-18e3-4a55-a480-8d10ba51d354";
const base = { session: { id: "staff-session", tenant_id: tenant, branch_id: branch, device_id: device,
  device_code: "POS-118", user_id: "fixture-staff", role: "staff", status: "active", shift_id: "shift-118" },
  permissions: ["sales:enter", "sale:create", "sales:list:view", "receipts:view"] };
const shift = { id: "shift-118", tenant_id: tenant, branch_id: branch, device_code: "POS-118", status: "open" };
class PosGuardError extends Error { constructor(code, message, status) { super(message); Object.assign(this,{code,status}); } }
const activeDevice = { id: device, device_code: "POS-118", status: "active" };
function moduleFor(scope=base, activeShift=shift, deviceResult={data:activeDevice,error:null}) {
  const module = { exports: {} };
  const transpiled = ts.transpileModule(read(root+"lib/pos-api-auth.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true
  });
  assert.equal(transpiled.diagnostics?.length,0);
  const filters = [];
  const deviceQuery = { select: columns=>{ assert.equal(columns,"id,device_code,status"); return deviceQuery; },
    eq: (column,value)=>{ filters.push([column,value]); return deviceQuery; },
    maybeSingle: async()=>{ assert.deepEqual(filters.splice(0),[["tenant_id",tenant],["branch_id",branch],["id",device],["device_code","POS-118"]]); return deviceResult; } };
  const stubs = {
    "@/lib/supabase-admin": { getSupabaseServiceClient:()=>({from:table=>{ assert.equal(table,"branch_devices"); return deviceQuery; }}) },
    "next/headers": { cookies: async()=>({get:()=>undefined}) },
    "@/lib/auth-context": { getAuthContext:()=>{throw Error("fallback forbidden")} },
    "@/lib/server/pos-session": { resolveSessionCookieConfig:()=>({sessionIdName:"test"}) },
    "@/lib/pos-session-guard": { PosGuardError, requirePosSession:async()=>scope,
      requireActiveShift:async()=>({scope,shift:activeShift}),
      requirePermission:(s,p)=>{ if(!s.permissions.includes(p)) throw new PosGuardError("permission_denied","Permission denied: "+p,403); }
    }
  };
  vm.runInNewContext(transpiled.outputText,{module,exports:module.exports,require:(p)=>{assert.ok(stubs[p],p);return stubs[p]}});
  return module.exports;
}
const changed = s=>({...base,session:{...base.session,...s}});
const tableView = m=>m.getPosApiAuthContext({requireBranchScope:true,requiredPermission:"tables:view"});
test("exact HUA staff sees branch tables without admin identity or general tables:manage",async()=>{
  const m=moduleFor();
  const auth=await tableView(m);
  assert.equal(auth.branchRole,"staff");assert.equal(auth.tenantId,tenant);assert.equal(auth.branchId,branch);
  for(const p of ["tables:manage","settings:view","users:manage","inventory:view","reports:view","monitor:view"])
    await assert.rejects(m.getPosApiAuthContext({requiredPermission:p}),{code:"permission_denied"});
});
test("staff elsewhere, foreign device, kitchen, accountant, inactive roles and missing sale capability are denied",async()=>{
  for(const s of [{tenant_id:"other"},{branch_id:"other"},{device_id:"other"},{device_code:"POS-119"},{device_id:null},{user_id:null},{status:"revoked"},{role:"accountant"}]){
    await assert.rejects(tableView(moduleFor(changed(s))));
    await assert.rejects(moduleFor(changed(s)).getPosTableCashierOpenAuthContext());
  }
  await assert.rejects(tableView(moduleFor(changed({role:"kitchen"}))),{code:"forbidden_kitchen_role"});
  await assert.rejects(tableView(moduleFor({...base,permissions:[]})));
});
test("opening requires current exact bound open shift and cashier sale permission",async()=>{
  const result=await moduleFor().getPosTableCashierOpenAuthContext();
  assert.equal(result.staffShiftId,shift.id);assert.equal(result.auth.branchRole,"staff");
  for(const field of [{id:"other"},{tenant_id:"other"},{branch_id:"other"},{device_code:"POS-119"},{status:"closed"}])
    await assert.rejects(moduleFor(base,{...shift,...field}).getPosTableCashierOpenAuthContext(),{code:"shift_scope_mismatch"});
  await assert.rejects(moduleFor(changed({shift_id:null})).getPosTableCashierOpenAuthContext(),{code:"missing_active_shift"});
  await assert.rejects(moduleFor({...base,permissions:["sales:enter"]}).getPosTableCashierOpenAuthContext(),{code:"permission_denied"});
});
test("cashier table exception fails closed for disabled, maintenance, missing, foreign or unavailable device",async()=>{
  for(const row of [{...activeDevice,status:"inactive"},{...activeDevice,status:"maintenance"},{...activeDevice,status:"unknown"},{...activeDevice,id:"other"},{...activeDevice,device_code:"POS-119"},null]){
    const m=moduleFor(base,shift,{data:row,error:null});
    await assert.rejects(tableView(m),{code:"pos_device_unavailable",status:423});
    await assert.rejects(m.getPosTableCashierOpenAuthContext(),{code:"pos_device_unavailable",status:423});
  }
  const m=moduleFor(base,shift,{data:null,error:{message:"fixture lookup error"}});
  await assert.rejects(tableView(m),{code:"pos_device_policy_unavailable",status:503});
  await assert.rejects(m.getPosTableCashierOpenAuthContext(),{code:"pos_device_policy_unavailable",status:503});
});
test("owner and manager keep original table permissions (no operation bypass for non-pilot staff)",async()=>{
  for(const role of ["owner","manager"]){
    const scope={...changed({role,tenant_id:"other",branch_id:"other"}),permissions:["tables:view","tables:manage"]};
    assert.equal((await tableView(moduleFor(scope))).branchRole,role);
    assert.equal((await moduleFor(scope).getPosTableCashierOpenAuthContext()).staffShiftId,null);
  }
});
test("real routes have table permission and feature scope preserved; only opening a bill and issuing a QR opt into cashier mutation",()=>{
  for(const path of ["tables/route.ts","tables/[tableId]/bill/route.ts","tables/[tableId]/qr-orders/route.ts"])
    assert.match(read(root+"app/api/pos/"+path),/requiredPermission: "tables:view"/);
  const open=read(root+"app/api/pos/tables/[tableId]/open-bill/route.ts");
  const cancel=read(root+"app/api/pos/tables/[tableId]/cancel-empty-bill/route.ts");
  assert.match(open,/getPosTableCashierOpenAuthContext\(\)/);
  assert.match(open,/let openShiftId: string \| null = staffShiftId/);
  assert.match(open,/if \(staffShiftId\)/);
  assert.match(cancel,/requiredPermission: "tables:manage"/);
  assert.doesNotMatch(cancel,/getPosTableCashierOpenAuthContext/);
  assert.match(cancel,/cancelEmptyTableBillSession\(\{ auth, tableId \}\)/);
  for(const path of ["tables/[tableId]/move-bill/route.ts","tables/[tableId]/qr-orders/route.ts"])
    assert.match(read(root+"app/api/pos/"+path),/requiredPermission: "tables:manage"/);
  const qrIssue=read(root+"app/api/pos/tables/[tableId]/qr-order/route.ts");
  assert.match(qrIssue,/getPosTableCashierQrIssueAuthContext\(\)/);
  assert.match(qrIssue,/requirePosApiFeature\(auth, "qr_table_ordering"\)/);
  assert.match(qrIssue,/issueTableQrSessionWithPolicy\(\{ auth, tableId, requestOrigin: origin \}\)/);
  assert.match(qrIssue,/action: "table_qr_order_link_issued"/);
  const issuer=read(root+"lib/table-qr-issuance.ts");
  assert.match(issuer,/\.eq\("tenant_id", auth.tenantId\)\s*\.eq\("branch_id", auth.branchId\)\s*\.eq\("id", tableId\)/);
  assert.match(issuer,/\.eq\("tenant_id", auth.tenantId\)\s*\.eq\("branch_id", auth.branchId\)\s*\.eq\("table_id", tableId\)\s*\.in\("status", ACTIVE_TABLE_SESSION_STATUSES\)/);
  assert.match(issuer,/if \(!tableSession\) throw new Error\("table_session_not_open"\)/);
  assert.match(issuer,/throw new Error\("table_not_open"\)/);
  for(const source of [open,cancel]) assert.match(source,/requirePosApiFeature\(auth, "table_management"\)/);
});
test("staff receipt link respects authenticated branch response, existing feature and IT menu policies",()=>{
  const sidebar=read(root+"components/pos-preview/pos-shell-sidebar.tsx");
  const menu=read(root+"components/pos-preview/pos-staff-menu.tsx");
  assert.match(sidebar,/body.data.is_custom === true/);
  assert.ok(sidebar.includes(tenant)&&sidebar.includes(branch));
  assert.match(sidebar,/body.data.features.receipt_reprint_history === true/);
  assert.match(sidebar,/setHuaStaffReceiptAllowed\(false\)/);
  assert.match(menu,/sessionRole === "staff" && isCustom && huaStaffReceiptAllowed/);
  assert.match(menu,/isCustomPosMenuVisible\(posMenuKeyForRoute\(item.href\)/);
  assert.match(menu,/const moreVisible = effectiveRole === "owner" \|\| effectiveRole === "manager"/);
});

test("QR issuance accepts exact active POS-118 cashier but does not grant table management",async()=>{
  const m=moduleFor();
  const auth=await m.getPosTableCashierQrIssueAuthContext();
  assert.equal(auth.tenantId,tenant);
  assert.equal(auth.branchId,branch);
  assert.equal(auth.userId,base.session.user_id);
  assert.equal(auth.branchRole,"staff");
  await assert.rejects(m.getPosApiAuthContext({requiredPermission:"tables:manage"}),{code:"permission_denied"});
});
test("QR issuance denies out-of-scope cashier and missing capabilities or shift",async()=>{
  for(const s of [{tenant_id:"other"},{branch_id:"other"},{device_id:"other"},{device_code:"POS-119"},{device_id:null},{user_id:null},{status:"revoked"},{role:"accountant"},{role:"kitchen"}])
    await assert.rejects(moduleFor(changed(s)).getPosTableCashierQrIssueAuthContext());
  for(const permissions of [[],["sales:enter"],["sale:create"]])
    await assert.rejects(moduleFor({...base,permissions}).getPosTableCashierQrIssueAuthContext());
  await assert.rejects(moduleFor(changed({shift_id:null})).getPosTableCashierQrIssueAuthContext(),{code:"missing_active_shift"});
  for(const field of [{id:"other"},{tenant_id:"other"},{branch_id:"other"},{device_code:"POS-119"},{status:"closed"}])
    await assert.rejects(moduleFor(base,{...shift,...field}).getPosTableCashierQrIssueAuthContext(),{code:"shift_scope_mismatch"});
});
test("QR issuance fails closed on device disable, missing row and read failure",async()=>{
  for(const row of [{...activeDevice,status:"inactive"},{...activeDevice,status:"maintenance"},{...activeDevice,status:"unknown"},{...activeDevice,id:"other"},{...activeDevice,device_code:"POS-119"},null])
    await assert.rejects(moduleFor(base,shift,{data:row,error:null}).getPosTableCashierQrIssueAuthContext(),{code:"pos_device_unavailable",status:423});
  await assert.rejects(moduleFor(base,shift,{data:null,error:{message:"fixture lookup error"}}).getPosTableCashierQrIssueAuthContext(),{code:"pos_device_policy_unavailable",status:503});
});
test("QR issuance preserves owner and manager table management permissions unchanged",async()=>{
  for(const role of ["owner","manager"]){
    const scope=changed({role,tenant_id:"other",branch_id:"other"});
    await assert.rejects(moduleFor(scope).getPosTableCashierQrIssueAuthContext(),{code:"permission_denied"});
    const auth=await moduleFor({...scope,permissions:["tables:manage"]}).getPosTableCashierQrIssueAuthContext();
    assert.equal(auth.branchRole,role);
    assert.equal(auth.tenantId,"other");
  }
});

function qrRouteFor(authModule,{featureEnabled=true,issueError=null,sessionScope=base,ready=true,readinessError=false,existingJob=null,jobLookupError=false}={}){
  const module={exports:{}};
  const calls=[];
  class PosTimeoutError extends Error {}
  const stubs={
    "@/lib/audit-log":{appendAuditLog:async args=>{calls.push(["audit",args]);}},
    "@/lib/http":{fail:(code,message,status)=>({code,status,headers:new Headers()}),ok:(data,status)=>({data,status,headers:new Headers()})},
    "@/lib/pos-api-auth":authModule,
    "@/lib/pos-session-guard":{requirePosSession:async()=>sessionScope},
    "@/lib/printing/pos118-checkout-print-status":pos118PrintScope,
    "@/lib/supabase-admin":{getSupabaseServiceClient:()=>({from:name=>{assert.equal(name,"print_jobs"); const filters=[]; return {select(value){assert.equal(value,"id,status");return this;},eq(key,value){filters.push([key,value]);return this;},async maybeSingle(){assert.deepEqual(filters,[["tenant_id",tenant],["branch_id",branch],["printer_id","qa-profile"],["idempotency_key","pos118-table-qr:qr-test"],["metadata->>table_id","table-test"],["metadata->>table_qr_session_id","qr-test"],["metadata->>request_source","pos_table_qr_print"],["metadata->>document_type","table_qr"]]);return {data:existingJob,error:jobLookupError?{message:"fixture job lookup error"}:null};}};}})},
    "@/lib/printing/pos118-qa59-qr-readiness":{POS118_QA59_QR_PROFILE:"qa-profile",getReadyPos118Qa59QrRoute:async()=>{if(readinessError) throw Error("fixture readiness failed");return ready?{printer:{id:"qa-profile"}}:null;}},
    "@/lib/pos-api-feature-guard":{
      requirePosApiFeature:async(auth,feature)=>{
        calls.push(["feature",auth,feature]);
        if(!featureEnabled) throw Error("feature_disabled");
      },
      featureGateFail:error=>error.message==="feature_disabled"?{status:403}:null
    },
    "@/lib/pos-resilience":{PosTimeoutError,withTimeout:async promise=>promise},
    "@/lib/table-qr-issuance":{issueTableQrSessionWithPolicy:async args=>{
      calls.push(["issue",args]);
      if(issueError) throw Error(issueError);
      return {qr_session_id:"qr-test",table_id:args.tableId,table_session_id:"bill-test"};
    }}
  };
  const transpiled=ts.transpileModule(read(root+"app/api/pos/tables/[tableId]/qr-order/route.ts"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true
  });
  assert.equal(transpiled.diagnostics?.length,0);
  vm.runInNewContext(transpiled.outputText,{module,exports:module.exports,require:p=>{assert.ok(stubs[p],p);return stubs[p]},URL,Error});
  return {calls,post:tableId=>module.exports.POST(new Request("https://example.invalid/api/qr",{method:"POST"}),{params:Promise.resolve({tableId})})};
}
test("QR POST authorizes before feature gate and issue; audit remains scoped",async()=>{
  const r=qrRouteFor(moduleFor());
  const response=await r.post("table-test");
  assert.equal(response.status,201);
  assert.equal(response.data.pos118_native_qr_print,true);
  assert.equal(r.calls.map(c=>c[0]).join(","),"feature,issue,audit");
  assert.equal(r.calls[0][2],"qr_table_ordering");
  assert.equal(r.calls[1][1].auth.tenantId,tenant);
  assert.equal(r.calls[1][1].auth.branchId,branch);
  assert.equal(r.calls[1][1].auth.branchRole,"staff");
  assert.equal(r.calls[1][1].tableId,"table-test");
  assert.equal(r.calls[2][1].tenantId,tenant);
  assert.equal(r.calls[2][1].branchId,branch);
  assert.equal(r.calls[2][1].actorUserId,base.session.user_id);
});
test("QR POST never invokes issuance on auth or feature denial; closed bill never audits",async()=>{
  const denied=qrRouteFor(moduleFor(changed({device_code:"POS-119"})));
  assert.notEqual((await denied.post("table-test")).status,201);
  assert.equal(denied.calls.length,0);
  const disabled=qrRouteFor(moduleFor(),{featureEnabled:false});
  assert.equal((await disabled.post("table-test")).status,403);
  assert.equal(disabled.calls.map(c=>c[0]).join(","),"feature");
  for(const issueError of ["table_not_open","table_session_not_open"]){
    const closed=qrRouteFor(moduleFor(),{issueError});
    assert.equal((await closed.post("table-test")).status,409);
    assert.equal(closed.calls.map(c=>c[0]).join(","),"feature,issue");
  }
});

test("QR issue selects the dedicated printer only for the same authenticated exact POS-118",async()=>{
  for(const session of [{...base.session,device_id:"other"},{...base.session,user_id:"other"},{...base.session,branch_id:"other"},{...base.session,tenant_id:"other"},{...base.session,device_code:"POS-119"}]){
    const result=await qrRouteFor(moduleFor(),{sessionScope:{...base,session}}).post("table-test");
    assert.equal(result.status,201);
    assert.equal(result.data.pos118_native_qr_print,undefined);
  }
});


test("QR issuance preserves legacy printing before QA59 activation or on readiness-read failure",async()=>{
  for(const opts of [{ready:false},{readinessError:true}]){
    const result=await qrRouteFor(moduleFor(),opts).post("table-test");
    assert.equal(result.status,201);
    assert.equal(result.data.pos118_native_qr_print,undefined);
  }
});


test("reopening a submitted native QR remains status-only when readiness is stale or unavailable",async()=>{
  for(const status of ["pending","printing","printed","failed"]){
    for(const opts of [{ready:false},{readinessError:true}]){
      const result=await qrRouteFor(moduleFor(),{...opts,existingJob:{id:"submitted-qr-job",status}}).post("table-test");
      assert.equal(result.status,201);
      assert.equal(result.data.pos118_native_qr_print,true);
      assert.equal(result.data.pos118_native_qr_existing_job.job_id,"submitted-qr-job");
      assert.equal(result.data.pos118_native_qr_existing_job.status,status);
    }
  }
});
test("unknown existing QR job lookup fails closed instead of advertising legacy print",async()=>{
  const r=await qrRouteFor(moduleFor(),{ready:false,jobLookupError:true}).post("table-test");
  assert.equal(r.status,503);
  assert.equal(r.code,"pos118_qr_job_status_unavailable");
});
