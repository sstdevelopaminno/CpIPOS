import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  getPos118PrintStatus, getPos118ProfilePrintStatus, isPos118PrintScope, POS118_PRINT_SCOPE, POS118_PRINT_PROFILE_IDS
} from "../../apps/backoffice-web/src/lib/printing/pos118-checkout-print-status.ts";

const job = (id, status, copy_count = 1) => ({ id, status, copy_count });

test("pilot excludes other shops, branches and devices even with identical codes", () => {
  assert.equal(isPos118PrintScope(POS118_PRINT_SCOPE), true);
  for (const field of ["tenant_id", "branch_id", "device_code"]) {
    assert.equal(isPos118PrintScope({ ...POS118_PRINT_SCOPE, [field]: "other" }), false);
    assert.equal(isPos118PrintScope({ ...POS118_PRINT_SCOPE, [field]: null }), false);
  }
});

test("deferred, queued, in-flight, partial and ambiguous spool are never called sent", () => {
  assert.equal(getPos118PrintStatus([], null), "waiting");
  assert.equal(getPos118PrintStatus([job("one", "pending")], null), "pending");
  assert.equal(getPos118PrintStatus([job("one", "retrying")], null), "pending");
  assert.equal(getPos118PrintStatus([job("one", "printing")], null), "printing");
  assert.equal(getPos118PrintStatus([job("one", "printed", 2)], null), "waiting");
  assert.equal(getPos118PrintStatus([job("one", "printed")], ["one", "two"]), "waiting");
  assert.equal(getPos118PrintStatus([job("one", "unrecognized")], null), "unknown");
  assert.equal(getPos118PrintStatus([job("one", "printed", 999)], null), "unknown");
  assert.equal(getPos118PrintStatus([job("one", "failed")], null), "failed");
  assert.equal(getPos118PrintStatus([job("one", "cancelled")], null), "failed");
  assert.equal(getPos118PrintStatus([job("one", "printed", 2), job("two", "printing", 2)], null), "printing");
  assert.equal(getPos118PrintStatus([job("one", "printed", 2), job("two", "printed", 2)], null), "sent");
  assert.equal(getPos118PrintStatus([job("one", "printed")], ["one"]), "sent");
});

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
test("read-only document monitor enforces authenticated pilot and exact job scope", () => {
  const src = read("apps/backoffice-web/src/app/api/pos/checkout-print-status/route.ts");
  assert.match(src, /requirePosSession\(\)/);
  assert.match(src, /if \(!isPos118PrintScope\(session\) \|\| session\.device_id !== POS118_DEVICE_ID\)/);
  for (const field of ["tenant_id", "branch_id", "order_id", "printer_role", "connection_type", "metadata->>routing_runtime_device_code"]) {
    assert.ok(src.includes('.eq("' + field + '"'), field);
  }
  assert.match(src, /\.in\("printer_id", \[\.\.\.POS118_PRINT_PROFILE_IDS\]\)/);
  assert.match(src, /query\.in\("id", ids\)/);
  assert.match(src, /\.in\("metadata->>request_source", document === "receipt" \? \["pos_payment"\] : \["pos_payment_notice","pos118_verified_payment_notice"\]\)/);
  assert.match(src, /\.limit\(POS118_MAX_JOBS \+ 1\)/);
  assert.doesNotMatch(src, /\.insert\(|\.update\(|\.delete\(|\.rpc\(|payload_html|payload_text|payload_json/);
});

test("cash, transfer and notice observe committed requests, no new print or sale request", () => {
  const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  assert.match(sales, /!retailWholesale && isPos118PrintScope\(.*\) && hasPos118NativePrintBridge\(\)/);
  assert.match(sales, /setReceiptSaved\(true\);\s*if \(pos118CheckoutPrintEnabled\) pos118ReceiptPrint\.begin\(cashReviewOrder\.order_id/);
  assert.match(sales, /await submitTransferPayment\(pendingPaymentEntry, true\);\s*if \(pos118CheckoutPrintEnabled\) pos118ReceiptPrint\.begin\(paidTransferOrder\.order_id/);
  assert.match(sales, /pos118NoticePrint\.begin\(transferReviewOrder\.order_id.*body\.data\.job_ids/);
  assert.match(sales, /status === "waiting" \|\| status === "pending" \|\| status === "printing"\) return/);
  const ui = read("apps/backoffice-web/src/components/pos/pos118-checkout-print-progress.tsx");
  assert.match(ui, /if \(!enabled \|\| !attempt\) return/);
  assert.match(ui, /status === "pending" && wakes < MAX_WAKES/);
  assert.match(ui, /const MAX_WAKES = 5/);
  assert.match(ui, /const WAKE_GAP_MS = 2500/);
  assert.match(ui, /now - lastWakeAt >= WAKE_GAP_MS/);
  assert.match(ui, /const MAX_WAIT_MS = 24000/);
  assert.match(ui, /controller\?\.abort\(\)/);
  assert.match(ui, /credentials: "include"/);
  assert.doesNotMatch(ui, /method: "POST"|\/api\/pos\/payments|\/reprint/);
});

test("both fixed POS-118 profiles individually report queued/ACK, mixed or foreign profile cannot be sent or woken", () => {
  assert.equal(POS118_PRINT_PROFILE_IDS.length, 2);
  assert.equal(new Set(POS118_PRINT_PROFILE_IDS).size, 2);
  const [old, newer] = POS118_PRINT_PROFILE_IDS;
  const j = (id, status, printer_id, copy_count = 1) => ({ id, status, printer_id, copy_count });
  for (const profile of [old, newer]) {
    assert.equal(getPos118ProfilePrintStatus([j("one", "pending", profile)], null), "pending");
    assert.equal(getPos118ProfilePrintStatus([j("one", "printed", profile)], ["one"]), "sent");
    assert.equal(getPos118ProfilePrintStatus([j("one", "printed", profile, 2)], null), "waiting");
  }
  assert.equal(getPos118ProfilePrintStatus([j("one", "printed", old, 2), j("two", "printed", newer, 2)], null), "unknown");
  assert.equal(getPos118ProfilePrintStatus([j("one", "pending", old), j("two", "printed", newer)], null), "unknown");
  assert.equal(getPos118ProfilePrintStatus([j("one", "printed", "foreign")], null), "unknown");
  assert.equal(getPos118ProfilePrintStatus([j("one", "pending", null)], null), "unknown");
  assert.equal(getPos118ProfilePrintStatus([], null), "waiting");
});
