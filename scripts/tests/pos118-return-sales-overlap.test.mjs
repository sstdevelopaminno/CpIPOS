import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isPos118PrintScope, POS118_PRINT_SCOPE } from "../../apps/backoffice-web/src/lib/printing/pos118-checkout-print-status.ts";
const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const page = read("apps/backoffice-web/src/app/preview/pos/page.tsx");
const entry = read("apps/backoffice-web/src/components/pos/pos-entry-gate.tsx");
const boot = read("apps/backoffice-web/src/components/pos/pos-initial-sales-mode-controller.tsx");

test("overlap is admitted only by the server-verified tenant, branch, code and registered device", () => {
  assert.equal(isPos118PrintScope(POS118_PRINT_SCOPE), true);
  for (const update of [{tenant_id:"other"},{branch_id:"other"},{device_code:"POS-119"},{device_code:null}]) {
    assert.equal(isPos118PrintScope({...POS118_PRINT_SCOPE,...update}), false);
  }
  assert.match(page, /requirePosPagePermission\("sale:create"/);
  assert.match(page, /await assertPosMenuPageAllowed\(scope.session.tenant_id, "\/preview\/pos", true\)/);
  assert.match(page, /overlapStartupChecks=\{isPos118PrintScope\(posMenuScope.session\) && posMenuScope.session.device_id === POS118_DEVICE_ID\}/);
  assert.match(entry, /overlapStartupChecks = false/);
});

test("starts authenticated entry and startup requests concurrently on POS-118 only", () => {
  const start = entry.indexOf('const sessionTask = fetchJsonWithTimeout(overlapStartupChecks ? "/api/pos/session/current?view=pos118_entry" : "/api/pos/session/current")');
  const warm = entry.indexOf("beginPos118StartupReads({ tenantId: scopeTenantId, branchId: scopeBranchId }, isCancelled)");
  const complete = entry.indexOf("await sessionTask");
  assert.ok(start >= 0 && start < warm && warm < complete);
  const sessionRoute = read("apps/backoffice-web/src/app/api/pos/session/current/route.ts");
  assert.match(sessionRoute, /view === "pos118_entry" && isPos118ChoiceScope\(scope.session\)/);
  assert.match(sessionRoute, /const scope = await requirePosSession\(\)/);
  assert.match(sessionRoute, /shiftMetricsCache = pos118SalesEntry \? null : await readThroughRuntimeCache/);
  assert.match(entry, /const warm = overlapStartupChecks && scopeTenantId && scopeBranchId/);
  const helper = boot.slice(boot.indexOf("export function beginPos118StartupReads"), boot.indexOf("export type Pos118StartupReads"));
  assert.match(helper, /profileTask: fetchCurrentProductProfile/);
  assert.match(helper, /orderTask: boundedStartupFetch\(SALES_MODE_ORDER_API/);
  assert.match(helper, /featureTask: readFreshStartupFeatures\(isCancelled\)/);
});

test("a failed or mismatched session cannot hand off preloaded reads; shift and permissions still gate UI", () => {
  assert.match(entry, /if \(!sessionRes.ok \|\| !sessionBody\?\.data\)/);
  assert.match(entry, /if \(warm && !samePos118\) \{\s*setSession\(null\)/);
  assert.match(entry, /current.device.id === POS118_DEVICE_ID/);
  assert.match(entry, /current.device.status === "active" && !current.device.block_sales/);
  assert.match(entry, /current.has_active_shift && current.shift\?\.status === "open" && current.permissions.includes\("sales:enter"\)/);
  assert.match(entry, /if \(entryAccepted\) setStartupReads\(warm\)/);
  assert.match(entry, /if \(hasActiveShift && canEnterSales\)/);
});

test("preloaded fresh grants are scope-checked, never cached, and expired success is rechecked", () => {
  assert.match(boot, /FEATURES_API = "\/api\/pos\/features\?refresh=1"/);
  assert.match(boot, /response.status === 401 \|\| response.status === 403/);
  assert.match(boot, /result.payload.data.tenant_id !== scope.tenantId \|\| result.payload.data.branch_id !== scope.branchId/);
  assert.match(boot, /POS118_PREFETCH_MAX_AGE_MS = 5_000/);
  assert.match(boot, /performance.now\(\) - result.completedAt > POS118_PREFETCH_MAX_AGE_MS\s*\? await readFreshStartupFeatures/);
  assert.match(boot, /if \(!payload\?\.data\) return fail\("POS-START-FEATURES"\)/);
  assert.match(boot, /if \(!authorizedMode\) return fail\("POS-START-GRANTS"\)/);
  assert.match(boot, /onStartupModeReady=\{onReady\} onStartupModeBlocked=\{onBlocked\}/);
});

test("retry and route unmount discard old preloads; other stores retain sequential startup", () => {
  assert.match(entry, /if \(overlapStartupChecks\) setStartupReads\(null\)/);
  assert.match(entry, /useEffect\(\(\) => \(\) => \{ loadGeneration.current \+= 1; \}, \[\]\)/);
  assert.match(entry, /if \(isCancelled\(\)\) return/);
  assert.match(boot, /const warm = attempt === 0 \? startupReads : null/);
  assert.match(boot, /else \{\s*payload = await readFreshStartupFeatures\(\(\) => cancelled\)/);
  assert.match(boot, /warm\?\.profileTask \?\? fetchCurrentProductProfile/);
  assert.match(boot, /warm\?\.orderTask \?\? boundedStartupFetch/);
});
