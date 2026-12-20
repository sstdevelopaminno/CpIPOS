import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const root = "apps/backoffice-web/src/";
const source = read(root + "lib/hua-pos-orientation.ts");
// Execute the exact pure functions without importing TypeScript on Node 22.
const js = source.replace(/export type PosOrientation[^;]+;\n/, "")
  .replace(/export /g, "").replace(/session: \{[^}]+\}/, "session")
  .replace(/\): string \| null/g, ")").replace(/value: unknown\): PosOrientation/g, "value)")
  .replace(/scopeKey: string \| null\): boolean/g, "scopeKey)")
  .replace(/width: number, height: number, physicalPortrait: boolean \| null = null\): boolean/g, "width, height, physicalPortrait = null)");
const {huaOrientationScopeKey, isPos118HuaUiScope, parsePosOrientation, supportsPortrait, HUA_ORIENTATION_TENANT, HUA_ORIENTATION_BRANCH} = runInNewContext(js + "\n;({huaOrientationScopeKey,isPos118HuaUiScope,parsePosOrientation,supportsPortrait,HUA_ORIENTATION_TENANT,HUA_ORIENTATION_BRANCH})");
const eligible={tenant_id:HUA_ORIENTATION_TENANT,branch_id:HUA_ORIENTATION_BRANCH,device_id:"device-118",device_code:"POS-118",role:"owner"};
test("orientation preference is isolated to verified branch and assigned device",()=>{
  const key=huaOrientationScopeKey(eligible);
  assert.ok(key.endsWith(":device-118"));
  assert.notEqual(key,huaOrientationScopeKey({...eligible,device_id:"other-device"}));
  for(const other of [{tenant_id:"other"},{branch_id:"other"},{device_id:null},{device_code:" "},{role:" KITCHEN "}]) assert.equal(huaOrientationScopeKey({...eligible,...other}),null);
  assert.equal(parsePosOrientation(null),"landscape");
  assert.equal(parsePosOrientation("invalid"),"landscape");
  assert.equal(parsePosOrientation("portrait"),"portrait");
});
test("tablet and phone portrait, minimum width and keyboard resizing",()=>{
  for(const [w,h] of [[320,568],[390,844],[768,1024],[820,1180]]) assert.equal(supportsPortrait(w,h),true);
  assert.equal(supportsPortrait(319,800),false);
  assert.equal(supportsPortrait(1024,768),false);
  assert.equal(supportsPortrait(390,300,true),true);
  assert.equal(supportsPortrait(390,844,false),false);
});
test("server uses current session, Custom policy and active MDM device",()=>{
  const api=read(root+"app/api/pos/display-orientation/route.ts");
  const policy=read(root+"lib/server/hua-pos-orientation-policy.ts");
  assert.match(api,/await requirePosSession\(\)/);
  assert.match(api,/loadHuaOrientationKey\(session\)/);
  assert.match(api,/device.status !== "active" \|\| device.block_sales/);
  assert.match(api,/private, no-store/);
  assert.match(policy,/isTenantCustomPosPackage\(session.tenant_id\)/);
  assert.match(policy,/isCustomPosMenuVisible\("main.settings"/);
  assert.match(policy,/isCustomPosMenuVisible\("settings.placement"/);
});
test("portrait UI opt-in scopes CSS, preserves print agent and component identity",()=>{
  const frame=read(root+"components/pos-preview/pos-shell-frame.tsx");
  const layout=read(root+"app/preview/pos/layout.tsx");
  const css=read(root+"app/preview/pos/hua-pos-orientation.css");
  assert.match(frame,/portraitActive \? managedPlacement \?\? "top" : placement/);
  assert.match(frame,/<BrowserPrintAgent \/>/);
  assert.match(frame,/key="sidebar"/);
  assert.match(frame,/key="content"/);
  assert.match(layout,/devicePolicy.status === "active" \? await loadHuaOrientationKey\(scope.session\)/);
  assert.match(css,/@media screen/);
  assert.match(css,/data-hua-portrait-active="true"/);
  assert.doesNotMatch(css,/@media print/);
  assert.match(css,/\.posui-cart-summary-bar \{ display: block/);
});
test("POS-118 presentation accepts exactly the server-produced tenant, branch and device key",()=>{
  const target={...eligible,device_id:"03af6b52-18e3-4a55-a480-8d10ba51d354"};
  const key=huaOrientationScopeKey(target);
  assert.equal(isPos118HuaUiScope(key),true);
  for(const other of [{tenant_id:"other"},{branch_id:"other"},{device_id:"other-device"},{device_id:null},{role:"kitchen"}]){
    assert.equal(isPos118HuaUiScope(huaOrientationScopeKey({...target,...other})),false);
  }
  assert.equal(isPos118HuaUiScope(null),false);
  assert.equal(isPos118HuaUiScope(key+":other"),false);
});
test("POS-118 layout extension is screen only, with no unscoped selectors",()=>{
  const orientation=read(root+"components/pos-preview/hua-pos-orientation.tsx");
  const sidebar=read(root+"components/pos-preview/pos-shell-sidebar.tsx");
  const css=read(root+"app/preview/pos/hua-pos-orientation.css");
  assert.match(orientation,/data-hua-pos118-ui=\{isPos118HuaUiScope\(scopeKey\) \? "true" : undefined\}/);
  assert.match(sidebar,/data-pos-shell-menu-scroll="true"/);
  const scoped=css.slice(css.indexOf("/* POS-118 appearance only:"));
  assert.match(scoped,/@media screen/);
  assert.doesNotMatch(scoped,/@media print/);
  const selectors=[...scoped.matchAll(/^\s*(\.pos-app-root[^\n]+)\s*\{/gm)].map(x=>x[1]);
  assert.equal(selectors.length,7);
  for(const selector of selectors) assert.match(selector,/^\.pos-app-root\[data-hua-pos118-ui="true"\] /);
  assert.match(scoped,/\[data-pos-shell-menu-scroll="true"\]/);
  assert.match(scoped,/\.posui-cart-drawer__body/);
});
