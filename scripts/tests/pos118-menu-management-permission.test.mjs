import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = path => readFileSync(new URL("../../apps/backoffice-web/src/" + path, import.meta.url), "utf8");
const route = read("app/api/pos/pos118-menu-order/route.ts");
const nav = read("components/pos-ui/pos-category-nav.tsx");
const sync = read("components/pos/pos118-menu-order-sync.ts");
const sales = read("components/pos/pos-sales-module.tsx");

test("POST ignores client role and denies all non-owner/manager sessions before reading or saving", async () => {
  const roleFn = route.match(/const canManageMenuOrder = .*;/)?.[0].replace("(role: unknown)", "(role)");
  const post = route.slice(route.indexOf("export async function POST(")).replace("export async function POST(request:Request)", "async function POST(request)");
  assert.ok(roleFn && post.startsWith("async function POST"));
  for (const role of ["staff", "cashier", "admin", "owner ", null, undefined, "owner", "manager"]) {
    let reads = 0, saves = 0;
    const context = vm.createContext({
      scope: async () => ({ session: { role } }),
      fail: (code, message, status) => ({code,status}), ok: value => ({value}),
      failed: e => { throw e; }, savePos118MenuOrder: async body => { saves++; return body; }
    });
    vm.runInContext(roleFn + "\n" + post, context);
    const result = await context.POST({text: async () => { reads++; return JSON.stringify({role:"owner",categories:["A"],products:{}}); }});
    const permitted = role === "owner" || role === "manager";
    assert.equal(reads, permitted ? 1 : 0);
    assert.equal(saves, permitted ? 1 : 0);
    if (!permitted) assert.equal(result.status, 403);
  }
});

test("existing authenticated tenant, branch and device guard remains on read and write", () => {
  assert.match(route, /await requirePosSession\(\)/);
  assert.match(route, /requirePermission\(value,"sale:create"\)/);
  assert.match(route, /!isPos118ChoiceScope\(value.session\)/);
  assert.match(route, /can_manage:canManageMenuOrder\(s.session.role\)/);
});

test("POS118-only management buttons are distinct gradients; denied role cannot open or change either dialog", () => {
  assert.match(sales, /const pos118MenuProtected = pos118ManualKitchen \|\| \(!retailWholesale && pos118KitchenScopeLoading\)/);
  assert.match(sales, /const canManageSalesMenu = !pos118MenuProtected \|\| pos118MenuAccess\?\.canManage === true/);
  assert.match(sales, /menuManagerOpen && canManageSalesMenu/);
  assert.match(sales, /function moveMenuProduct\([^\n]+\n\s*if \(!canManageSalesMenu\) return/);
  assert.match(sales, /function resetMenuOrder\(\) \{\n\s*if \(!canManageSalesMenu\) return/);
  assert.match(nav, /protectMenuActions = false/);
  assert.match(nav, /const locked = protectMenuActions && !canManageMenu/);
  assert.match(nav, /const open = !locked && order.enabled/);
  assert.match(nav, /style=\{actionStyle\("category"\)\} disabled=\{locked \|\| !order.ready/);
  assert.match(nav, /style=\{actionStyle\("menu"\)\} disabled=\{locked\}/);
  assert.match(nav, /linear-gradient\(135deg, #0369a1, #1d4ed8\)/);
  assert.match(nav, /linear-gradient\(135deg, #6d28d9, #9333ea\)/);
  assert.match(nav, /if \(!locked\) order.move/);
  assert.match(nav, /if \(!locked\) order.reset/);
});

test("no staff automatic sync; server verified grant only, no cached management permission", () => {
  assert.match(sales, /pos118SyncBranch=\{pos118MenuAccess\?\.canManage \? pos118MenuAccess.branchName : null\}/);
  assert.match(sync, /canManage: result.data.can_manage === true/);
  assert.match(sync, /const enabled=Boolean\(branch\) && scope\?\.tenantId===POS118_CHOICE_SCOPE.tenant_id && scope\?\.branchId===POS118_CHOICE_SCOPE.branch_id/);
  assert.match(sync, /if\(!enabled\|\|!ready\|\|!branch\|\|!scopeKey\|\|!categories.length\) return/);
  assert.match(sync, /return enabled \? access : null/);
  assert.match(sync, /setAccess\(null\)/);
});

test("focus reauthorization preserves dedup and reads category preferences from current storage", () => {
  assert.match(sync, /useEffect\(\(\)=>\{previous.current=null;\},\[scopeKey\]\)/);
  const refreshEffect = sync.slice(sync.indexOf("scopeGeneration.current++;"), sync.indexOf("// Read the cashier"));
  assert.doesNotMatch(refreshEffect, /previous.current=null/);
  assert.match(sync, /JSON.parse\(localStorage.getItem\(scopeKey\)\?\?"\[\]"\)/);
  assert.match(sync, /orderedCategories\(categories,saved\)/);
  assert.match(nav, /usePos118MenuOrderSync\(scope, order.ready, ids, pos118SyncBranch\)/);
  assert.doesNotMatch(sync, /window.addEventListener\("focus",sync\)/);
});

test("two-tab permission refresh cannot replay the old snapshot or bypass a revoked grant", async () => {
  const code = sync.slice(sync.indexOf("export function usePos118MenuOrderSync("))
    .replace("export function usePos118MenuOrderSync(scope:{tenantId:string|null;branchId:string|null}|undefined,ready:boolean,categories:string[],branch:string|null = null)", "function usePos118MenuOrderSync(scope,ready,categories,branch=null)")
    .replaceAll("useRef<string|null>", "useRef")
    .replace("const stored:unknown", "const stored")
    .replace("(value):value is string=>", "(value)=>")
    .replace("(body:string)=>", "(body)=>");
  const scope = {tenantId:"tenant",branchId:"branch"};
  const raw = ["A", "B"];
  let stored = ["B","A"], sent = [], refs = [], effects = [], timers = new Map(), timerId = 0;
  let refIndex, effectIndex;
  const context=vm.createContext({
    POS118_CHOICE_SCOPE: {tenant_id:"tenant",branch_id:"branch"},
    huaCategoryOrderKey: (t,b) => t && b ? t+":"+b : null,
    orderedCategories: (ids,saved) => [...new Set([...saved.filter(x=>ids.includes(x)),...ids])],
    makePos118MenuOrderSnapshot: categories => ({categories, products:{}}),
    localStorage: {getItem:key => key==="tenant:branch"?JSON.stringify(stored):"{}"},
    useRef: value => {const i=refIndex++; return refs[i]??(refs[i]={current:value});},
    useEffect: (fn,deps) => {
      const i=effectIndex++;
      const old=effects[i];
      if(deps && old?.deps && deps.every((x,j)=>Object.is(x,old.deps[j])))return;
      old?.cleanup?.();
      effects[i]={deps,cleanup:fn()};
    },
    window:{setTimeout:fn=>{timers.set(++timerId,fn);return timerId;},clearTimeout:id=>timers.delete(id)},
    fetch: async (_url,opts)=>{sent.push(JSON.parse(opts.body).categories);return {ok:true};},
    AbortSignal
  });
  vm.runInContext(code,context);
  async function render(branch,activeScope=scope) {
    refIndex=0;effectIndex=0;
    context.usePos118MenuOrderSync(activeScope,true,raw,branch);
    const pending=[...timers.values()];timers.clear();
    pending.forEach(fn=>fn());
    for(let i=0;i<8;i++) await Promise.resolve();
  }
  await render("Shop");
  assert.deepEqual(sent,[["B","A"]]);
  await render(null);
  await render("Shop");
  assert.deepEqual(sent,[["B","A"]],"same permission refresh must not republish");
  stored=["A","B"]; // another tab changes the shared preference
  await render(null);
  await render("Shop");
  assert.deepEqual(sent,[["B","A"],["A","B"]],"publishes only the current shared order");
  await render(null);
  stored=["B","A"];
  await render(null);
  assert.equal(sent.length,2,"no POST while role grant is missing");
  await render("Shop",{tenantId:"foreign",branchId:"branch"});
  assert.equal(sent.length,2,"other tenant cannot sync");
});

test("only protected POS118 category view follows same-device storage and focus changes", () => {
  const order=read("components/pos/hua-category-order.ts");
  assert.match(nav, /useHuaCategoryOrder\(scope\?\.tenantId \?\? null, scope\?\.branchId \?\? null, ids, protectMenuActions\)/);
  assert.match(order, /syncAcrossTabs = false/);
  assert.match(order, /if \(!syncAcrossTabs\) return/);
  assert.match(order, /event.storageArea === window.localStorage && \(event.key === key \|\| event.key === null\)/);
  assert.match(order, /window.addEventListener\("storage", onStorage\)/);
  assert.match(order, /window.removeEventListener\("storage", onStorage\)/);
});
