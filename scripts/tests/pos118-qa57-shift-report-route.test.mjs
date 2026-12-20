import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import vm from "node:vm";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const scopeSource = read("apps/backoffice-web/src/lib/printing/hua-pos118-shift-open-scope.ts");
const service = read("apps/backoffice-web/src/lib/printing/routed-print-service.ts");
const module = { exports: {} };
const transpiled = ts.transpileModule(scopeSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  reportDiagnostics: true
});
assert.equal(transpiled.diagnostics?.length, 0);
vm.runInNewContext(transpiled.outputText, { exports: module.exports, module, require: createRequire(import.meta.url) });
const { isHuaPos118ShiftOpenScope: openScope, isHuaPos118ShiftReplacementScope: replacementScope,
  isHuaPos118ShiftOpenRoute: openRoute, isHuaPos118ShiftReplacementRoute: replacementRoute } = module.exports;
const tenant = "81c69db0-930a-4312-9319-80fcf61b4449";
const branch = "98845064-c288-42ad-bf7c-80185e40c90b";
const code = "POS-118";
const device = "03af6b52-18e3-4a55-a480-8d10ba51d354";
const auth = { platformRole: "tenant_user", tenantId: tenant, branchId: branch, userId: "fixture-user", branchRole: "owner" };
const session = { status: "active", device_id: device, tenant_id: tenant, branch_id: branch, device_code: code, user_id: auth.userId, role: "owner" };
const old = { source: "assignment", purpose: "shift_report", printerDeviceId: "9deffcdf-a4a6-4f9d-b2aa-6a335a4ec5dc", runtimeDeviceCode: code,
  printer: { id: "684da171-58d4-40b8-a298-74bc14676693", tenant_id: tenant, branch_id: branch, enabled: true, printer_role: "receipt", connection_type: "BLUETOOTH_BRIDGE", paper_width_mm: 80, metadata: { agent_device_code: code } } };
const replacement = { ...old, printerDeviceId: "b9833c1f-9c4d-4563-9f55-bd8122e4831a", printer: { ...old.printer,
  id: "02ee72c8-083f-4c6c-a101-2acddd6b5a5a", metadata: { agent_device_code: code, transport_mode: "bluetooth",
  bluetooth_address: "AB:0A:01:6C:49:AE", qa_only: true, auto_cut: true, qa55_live_receipt_enabled: true, qa57_shift_report_enabled: true } } };
const patch = (route, fields) => ({...route, ...fields});
const printerPatch = (route, fields) => ({...route, printer:{...route.printer,...fields}});
const metaPatch = (fields) => printerPatch(replacement,{metadata:{...replacement.printer.metadata,...fields}});

test("POS118 replacement shift report scope binds authenticated user, exact device, tenant, branch and active session", () => {
  assert.equal(openScope(auth, session, code), true);
  assert.equal(replacementScope(auth, session, code), true);
  for (const altered of [{device_id:"other-device"}, {tenant_id:"other-tenant"}, {branch_id:"other-branch"}, {device_code:"POS-119"}, {user_id:"another-user"}, {status:"revoked"}, {role:"staff"}]) {
    assert.equal(replacementScope(auth,{...session,...altered},code), false);
  }
  for (const altered of [{tenantId:"other"}, {branchId:"other"}, {userId:"other"}, {platformRole:"platform_admin"}]) {
    assert.equal(replacementScope({...auth,...altered},session,code), false);
  }
  assert.equal(replacementScope(auth,session,"POS-119"),false);
  assert.equal(replacementScope(auth,undefined,code),false);
});

test("POS118 legacy open unchanged; 49:AE report needs exact assignment, private scope, QA57 flag and exact printer/MAC", () => {
  assert.equal(openRoute(old),true);
  assert.equal(replacementRoute(old),false);
  assert.equal(openRoute(replacement),false);
  assert.equal(openRoute(replacement,true),true);
  assert.equal(replacementRoute(replacement),true);
  for (const altered of [patch(replacement,{source:"legacy"}),patch(replacement,{purpose:"receipt"}),patch(replacement,{runtimeDeviceCode:"POS-119"}),patch(replacement,{printerDeviceId:"other"}),
    printerPatch(replacement,{id:"other"}),printerPatch(replacement,{tenant_id:"other"}),printerPatch(replacement,{branch_id:"other"}),printerPatch(replacement,{enabled:false}),printerPatch(replacement,{paper_width_mm:58}),printerPatch(replacement,{printer_role:"kitchen"}),printerPatch(replacement,{connection_type:"LOCAL_BRIDGE"}),
    metaPatch({agent_device_code:"POS-119"}),metaPatch({transport_mode:"lan"}),metaPatch({bluetooth_address:"AB:0A:8B:7E:2E:6D"}),metaPatch({bluetooth_mac:"AB:0A:8B:7E:2E:6D"}),metaPatch({qa_only:false}),metaPatch({qa55_live_receipt_enabled:false}),metaPatch({qa57_shift_report_enabled:false}),metaPatch({qa57_shift_report_enabled:undefined}),metaPatch({auto_cut:false})]) {
    assert.equal(replacementRoute(altered),false);
    assert.equal(openRoute(altered,true),false);
  }
});

test("only scoped, auto-first CUSTOM close with exact replacement; device-bound shift and single print attempt", () => {
  assert.match(service,/huaClosePilot=packageCode==="custom" && args\.kind==="close" &&\s*isHuaPos118ShiftReplacementScope/);
  assert.match(service,/args\.huaClosePilot && \(args\.opening \|\| args\.huaOpenPilot \|\| !args\.autoFirst \|\| !args\.mainAuto/);
  assert.match(service,/const scopedShiftQuery = huaShiftPilot \? shiftQuery\.eq\("device_code"/);
  assert.match(service,/else if \(args\.huaClosePilot\) \{\s*routes = routes\.filter\(isHuaPos118ShiftReplacementRoute\);\s*if \(routes\.length !== 1\) return \[\]/);
  assert.match(service,/thermalShift\s*\?\s*renderRwShiftSlip/);
  assert.match(service,/huaShiftPilot \? \{ maxRetryCount: 1 \}/);
  assert.match(service,/if\(!rwEnabled&&!mainAuto&&!huaOpenPilot&&!huaClosePilot\)return "not_enabled"/);
});
