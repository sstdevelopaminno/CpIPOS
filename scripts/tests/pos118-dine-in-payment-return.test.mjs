import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
const service = read("apps/backoffice-web/src/components/pos/services/pos-sales-service-module.ts");
const start = sales.indexOf("  function finishPos118PaidTable(");
const end = sales.indexOf("  function resetDeliveryDraft()", start);
assert.ok(start >= 0 && end > start);
const source = sales.slice(start, end);
const code = source.slice(source.indexOf("): boolean {") + 12, source.lastIndexOf("}"));
const finish = new Function("ctx", "order", "cleanupConfirmed", "receiptWarning", "with(ctx) {" + code + "}");
const ref = (current) => ({ current });
function setup(mode = "automatic", scoped = true) {
  const paid = { id: "A", status: "occupied", active_order_id: "paid", active_session_id: "session" };
  const other = { id: "B", status: "occupied", active_order_id: "other", active_session_id: "other-session" };
  const replacements = new Map();
  const notes = [];
  const storage = new Map([["cart", "takeaway"], ["active", "old"], ["selected", "A"]]);
  const ctx = {
    pos118ManualKitchen: scoped, quickMode: "dine_in", orderType: "dine_in",
    pos118CheckoutPrintEnabled: true, pos118ReceiptModeRef: ref(mode),
    selectedTableRef: ref(paid), cartRef: ref(["paid-item"]),
    pos118ReturnedReceiptRef: ref(null), pos118PaidOrderByTableRef: ref(new Map()),
    pos118PaidCacheEpochRef: ref(0), tableListCacheRef: ref({}), tableListFetchInFlightRef: ref({}),
    tableBillReloadPendingRef: ref(new Set(["A","B"])),
    tableBillIntentPrefetchedAtRef: ref(new Map([["A",1],["B",1]])),
    committedDineInCartByTableIdRef: ref({ A: [1], B: [2] }),
    dineInCashierMutationVersionRef: ref({ A: 1, B: 2 }),
    dineInCommittedMutationVersionRef: ref({ A: 1, B: 2 }),
    manualKitchenCommittedRef: ref(new Map([["A",1],["B",2]])),
    dineInDraftByTableIdRef: ref({ A: [1], B: [2] }),
    receiptAutoCloseTimerRef: ref(1), dineInDraftPersistTimerRef: ref(2), activeOrderPersistTimerRef: ref(3),
    receiptModalClosedRef: ref(false), receiptErrorRef: ref(null), tableViewModeRef: ref("floor"),
    DINE_IN_SELECTED_TABLE_KEY: "selected", ACTIVE_ORDER_KEY: "active", DINE_IN_DRAFT_KEY: "draft",
    invalidateTableUiContext: () => replacements.set("epoch", true),
    invalidateTableBillCache: id => replacements.set("invalidated", id),
    rememberDineInDraft: id => { delete ctx.dineInDraftByTableIdRef.current[id]; },
    clearClosedBillUiState: opts => replacements.set("clear", opts),
    setPosTables: update => replacements.set("tables", update([paid, other])),
    window: { clearTimeout: () => {} },
    localStorage: { removeItem: key => storage.delete(key), setItem: (key, value) => storage.set(key, value) },
    pushSubmitMessage: msg => notes.push(msg), localSaleLabel: (th) => th,
    fetchPosTablesRef: ref(async () => { replacements.set("refresh", true); return []; }),
  };
  for (const name of ["setDineInSessionBillNo","setSelectedTable","setPendingRestoreTableId","setCartDrawerOpen","setTableLoading","setTableViewModeState","setTableBrowserOpen","setReceiptSession","setReceiptSaved","setReceiptAutoPrinted","setReceiptError","setReceiptSaving"]) ctx[name] = value => replacements.set(name, value);
  return { ctx, replacements, storage, notes, other };
}

test("confirmed payment returns immediately, clears the paid table only and retains unrelated drafts", () => {
  const { ctx, replacements, storage, other } = setup();
  assert.equal(finish(ctx, { order_id: "paid", table_id: "A" }, true, null), true);
  assert.equal(replacements.get("setTableBrowserOpen"), true);
  assert.equal(ctx.selectedTableRef.current, null);
  assert.deepEqual(ctx.cartRef.current, []);
  assert.equal(ctx.pos118PaidCacheEpochRef.current, 1);
  assert.equal(ctx.pos118PaidOrderByTableRef.current.get("A"), "paid");
  assert.equal(replacements.get("tables")[0].status, "available");
  assert.equal(replacements.get("tables")[1], other);
  assert.deepEqual(ctx.dineInDraftByTableIdRef.current, { B: [2] });
  assert.equal(storage.get("cart"), "takeaway");
  assert.equal(storage.get("draft"), '{"B":[2]}');
  assert.equal(storage.has("active"), false);
  assert.equal(replacements.get("clear").preserveTakeawayDraft, true);
  assert.equal(replacements.get("setReceiptSession"), null);
  assert.equal(replacements.get("refresh"), true);
});

test("missing/failed release does not advertise availability; manual receipt remains accessible", () => {
  const { ctx, replacements, notes } = setup("manual");
  assert.equal(finish(ctx, { order_id: "paid", table_id: "A" }, false, null), true);
  assert.equal(replacements.has("tables"), false);
  assert.equal(replacements.get("setTableBrowserOpen"), true);
  assert.equal(replacements.has("setReceiptSession"), false);
  assert.equal(notes.length, 1);
});

test("different scope unchanged; late confirmation does not clear another table", () => {
  let { ctx, replacements } = setup("automatic", false);
  assert.equal(finish(ctx, { order_id: "paid", table_id: "A" }, true, null), false);
  assert.equal(replacements.size, 0);
  ({ ctx, replacements } = setup());
  ctx.selectedTableRef.current = { id: "B" };
  assert.equal(finish(ctx, { order_id: "paid", table_id: "A" }, true, null), true);
  assert.equal(ctx.selectedTableRef.current.id, "B");
  assert.equal(replacements.has("clear"), false);
});

test("cash, transfer and confirmed INET use the paid boundary; stale cache cannot revive paid items", () => {
  assert.match(sales, /finishPos118PaidTable\(cashReviewOrder, body.data\?\.table_cleanup_ok === true, printWarning\)/);
  assert.match(sales, /finishPos118PaidTable\(paidTransferOrder, tableCleanupConfirmed,/);
  assert.match(sales, /finishPos118PaidTable\(transferReviewOrder, false, null\)/);
  assert.match(service, /args\.onTableCleanupResult\?\.\(\(body.data as \{table_cleanup_ok\?: unknown\}\|null\)\?\.table_cleanup_ok === true\)/);
  assert.match(sales, /paidCacheEpoch !== pos118PaidCacheEpochRef.current/);
  assert.match(sales, /pos118PaidOrderByTableRef.current.get\(table.id\) === order.id/);
  assert.match(sales, /shouldReturnToTableBrowser && !alreadyReturned/);
  assert.doesNotMatch(source, /method: "POST"|submitTransferPayment\(|printReceipt\(/);
});
