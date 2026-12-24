import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const root = "apps/backoffice-web/src/";
const ui = read(root+"components/pos-preview/hua-pos-orientation.tsx");
const sidebar = read(root+"components/pos-preview/pos-shell-sidebar.tsx");
const css = read(root+"app/preview/pos/hua-pos-orientation.css");
const scope = "cpipos:hua-orientation:v1:81c69db0-930a-4312-9319-80fcf61b4449:98845064-c288-42ad-bf7c-80185e40c90b:03af6b52-18e3-4a55-a480-8d10ba51d354";
const scopedRules = css.slice(css.indexOf("/* HUA 002 / registered POS-118"));
test("POS-118 presentation opt-in is exact server-issued Custom scope, independent of orientation", () => {
  const preference = read(root+"lib/pos/pos118-login-orientation.ts");
  assert.ok(preference.includes('const POS118_CUSTOM_UI_SCOPE_KEY = "'+scope+'"'));
  assert.match(ui,/import \{ POS118_CUSTOM_UI_SCOPE_KEY, rememberPos118LoginScope \} from "@\/lib\/pos\/pos118-login-orientation"/);
  assert.match(ui,/data-hua-pos118-ui=\{scopeKey === POS118_CUSTOM_UI_SCOPE_KEY \? "true" : undefined\}/);
  const layout=read(root+"app/preview/pos/layout.tsx");
  assert.match(layout,/devicePolicy.status === "active" \? await loadHuaOrientationKey\(scope.session\)/);
  assert.match(layout,/<HuaOrientationRoot scopeKey=\{orientationKey\}>/);
  const policy=read(root+"lib/server/hua-pos-orientation-policy.ts");
  assert.match(policy,/isTenantCustomPosPackage\(session.tenant_id\)/);
});
test("horizontal menu has one scroll owner and retains accessible tap targets", () => {
  assert.match(sidebar,/isHorizontal \? "pos-shell-sidebar__horizontal-menu-scroll min-w-0 flex-1 overflow-hidden"/);
  assert.match(scopedRules,/\.pos-shell-sidebar__horizontal-menu-scroll \{[\s\S]*?overflow-x: auto;[\s\S]*?touch-action: pan-x;/);
  assert.match(scopedRules,/\.pos-shell-sidebar__horizontal-menu-scroll nav \{[\s\S]*?flex: 0 0 auto;[\s\S]*?overflow: visible;/);
  assert.match(scopedRules,/min-height: 44px/);
});
test("central cart has responsive sizing, larger text, accessible short-screen scrolling", () => {
  assert.match(scopedRules,/\.posui-cart-drawer-backdrop \{[\s\S]*?align-items: center;[\s\S]*?justify-items: center;/);
  assert.match(scopedRules,/width: min\(760px, 100%\)/);
  assert.match(scopedRules,/max-height: calc\(100dvh - 24px\)/);
  assert.match(scopedRules,/\.posui-cart-item__info p \{ font-size: 16px/);
  assert.match(scopedRules,/min-height: 48px/);
  assert.match(scopedRules,/@media screen and \(max-height: 640px\)/);
  for(const m of scopedRules.matchAll(/^\s*(\.pos-app-root[^\n]*?)\s*\{/gm))
    assert.ok(m[1].includes('[data-hua-pos118-ui="true"]'));
  assert.doesNotMatch(scopedRules, /@media print|\.posui-payment-modal|pointer-events: none/);
});
