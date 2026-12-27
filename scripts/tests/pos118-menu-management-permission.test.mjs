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
  assert.match(sync, /if\(!enabled\|\|!ready\|\|!branch\|\|!categories.length\) return/);
  assert.match(sync, /return enabled \? access : null/);
  assert.match(sync, /setAccess\(null\)/);
});
