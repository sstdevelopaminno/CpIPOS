import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const boot = read("apps/backoffice-web/src/components/pos/pos-initial-sales-mode-controller.tsx");
const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
const entry = read("apps/backoffice-web/src/components/pos/pos-entry-gate.tsx");

// Execute the actual effect body with deterministic props, ref and fetch spies.
const marker = "// A restored selected table deliberately keeps the browser closed.";
const effect = sales.slice(sales.indexOf(marker));
const body = effect.slice(effect.indexOf("useEffect(() => {") + "useEffect(() => {".length,
  effect.indexOf("}, [pos118RestoreOnEntry"));
assert.ok(body.length > 100 && body.length < 1500);
const run = new Function("pos118RestoreOnEntry", "isHydrated", "startupMode", "orderType",
  "pendingRestoreTableId", "posTables", "pos118RequestedRestoreTableRef", "fetchPosTablesRef", body);
function harness() {
  const requested = { current: null };
  const calls = [];
  const exec = ({ pilot = true, hydrated = true, mode = "dine_in", type = "dine_in",
    table = "table-a", tables = [], fails = false } = {}) =>
    run(pilot, hydrated, mode, type, table, tables, requested,
      { current: opts => { calls.push(opts); return fails ? Promise.reject(new Error("offline")) : Promise.resolve([]); } });
  return { requested, calls, exec };
}

test("exact entry handoff and fresh server feature scope precede the restoration prop", () => {
  assert.match(entry, /current.device.id === POS118_DEVICE_ID/);
  assert.match(entry, /current.has_active_shift && current.shift\?\.status === "open" && current.permissions.includes\("sales:enter"\)/);
  assert.match(entry, /if \(entryAccepted\) setStartupReads\(warm\)/);
  assert.match(boot, /Boolean\(startupReads &&\s*initialScope\?\.tenantId === POS118_PRINT_SCOPE.tenant_id &&\s*initialScope\?\.branchId === POS118_PRINT_SCOPE.branch_id\)/);
  assert.match(boot, /if \(pos118Entry && \(payload.data.tenant_id !== scope.tenantId \|\|\s*payload.data.branch_id !== scope.branchId\)\) return fail\("POS-START-SCOPE"\)/);
  assert.match(boot, /pos118RestoreOnEntry=\{pos118Entry && authorizedMode === "dine_in"\}/);
  assert.match(sales, /pos118RestoreOnEntry = false/);
});

test("restored table fetch starts immediately and once per unresolved table", () => {
  const { exec, calls, requested } = harness();
  exec();
  assert.deepEqual(calls, [{ timeoutMs: 8000, retries: 0, silent: true }]);
  exec(); exec({ fails: true });
  assert.equal(calls.length, 1);
  assert.equal(requested.current, "table-a");
  exec({ table: null });
  exec({ table: "table-b" });
  assert.equal(calls.length, 2);
});

test("other stations, unhydrated views, non-dine-in and resolved tables do not start a read", () => {
  const { exec, calls } = harness();
  for (const opts of [{ pilot: false }, { hydrated: false }, { mode: "home" },
    { type: "takeaway" }, { table: null }, { tables: [{ id: "table-a" }] }]) exec(opts);
  assert.equal(calls.length, 0);
});

test("read failure does not discard a draft, call readiness, or automatically loop", async () => {
  const { exec, calls, requested } = harness();
  exec({ fails: true });
  await Promise.resolve();
  exec();
  assert.equal(calls.length, 1);
  assert.equal(requested.current, "table-a");
  assert.doesNotMatch(body, /setCart|setActiveOrder|setSelectedTable|setPendingRestoreTableId|onStartupModeReady|setTableBrowserOpen/);
  assert.match(sales, /if \(!pendingRestoreTableId\) return;\s*if \(posTables.length === 0\) return;/);
  assert.match(sales, /tableBrowserOpen \|\| Boolean\(selectedTable\?\.id\)/);
});
