import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import {pos118LegacySalesWriteBlocked} from "../../apps/backoffice-web/src/lib/pos118/ingredient-price-scope.ts";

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
function moduleFor(scope=base, activeShift=shift, deviceResult={data:activeDevice,error:null}, exclusive=false) {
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
    "@/lib/pos118/legacy-sales-fence": { assertPos118LegacySalesWriteAllowed: s=>{ if(pos118LegacySalesWriteBlocked(s,exclusive)) throw new PosGuardError("pos118_exclusive_checkout_required","Use authorized POS-118 checkout",409); } },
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
test("real routes have table permission and feature scope preserved; only opening a bill opts into cashier mutation",()=>{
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
  for(const path of ["tables/[tableId]/move-bill/route.ts","tables/[tableId]/qr-order/route.ts","tables/[tableId]/qr-orders/route.ts"])
    assert.match(read(root+"app/api/pos/"+path),/requiredPermission: "tables:manage"/);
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

test("exclusive POS118 legacy auth denies writes, preserves read/auth and unrelated scopes",async()=>{
  const m=moduleFor(base,shift,{data:activeDevice,error:null},true);
  await assert.rejects(m.getPosApiAuthContext({legacySalesWrite:true,requiredPermission:"sale:create"}),{code:"pos118_exclusive_checkout_required",status:409});
  await assert.rejects(m.getPosTableCashierOpenAuthContext(),{code:"pos118_exclusive_checkout_required",status:409});
  assert.equal((await tableView(m)).branchRole,"staff");
  for(const field of [{tenant_id:"other"},{branch_id:"other"},{device_id:"other"},{device_code:"POS-119"}]){
    const other=moduleFor(changed(field),shift,{data:activeDevice,error:null},true);
    assert.equal((await other.getPosApiAuthContext({legacySalesWrite:true,requiredPermission:"sale:create"})).branchRole,"staff");
  }
  assert.equal((await moduleFor().getPosApiAuthContext({legacySalesWrite:true,requiredPermission:"sale:create"})).branchRole,"staff");
});
