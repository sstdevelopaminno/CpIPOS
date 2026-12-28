import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  getPos118PrintStatus, getPos118ProfilePrintStatus, getPos118DrawerCommandStatus, isPos118PrintScope, POS118_PRINT_SCOPE, POS118_PRINT_PROFILE_IDS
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
  assert.match(src, /\.eq\("metadata->>request_source", document === "receipt" \? "pos_payment" : "pos_payment_notice"\)/);
  assert.match(src, /\.limit\(POS118_MAX_JOBS \+ 1\)/);
  assert.doesNotMatch(src, /\.insert\(|\.update\(|\.delete\(|\.rpc\(|payload_html|payload_text|payload_json/);
});

test("cash, transfer and notice observe committed requests, no new print or sale request", () => {
  const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  assert.match(sales, /!retailWholesale && isPos118PrintScope\(.*\) && hasPos118NativePrintBridge\(\)/);
  assert.match(sales, /setReceiptSaved\(true\);\s*if \(pos118CheckoutPrintEnabled && receiptMode!=="manual" && receiptMode!=="unavailable"\) pos118ReceiptPrint\.begin\(cashReviewOrder\.order_id/);
  assert.match(sales, /await submitTransferPayment\(pendingPaymentEntry, true, \(confirmed\) => \{ tableCleanupConfirmed = confirmed; \}\);\s*if \(pos118ManualKitchen && pos118ReceiptModeRef.current === null\) updatePos118ReceiptMode\("unavailable"\);\s*if \(pos118CheckoutPrintEnabled && pos118ReceiptModeRef.current!=="manual" && pos118ReceiptModeRef.current!=="unavailable"\) pos118ReceiptPrint\.begin\(paidTransferOrder\.order_id/);
  assert.match(sales, /pos118NoticePrint\.begin\(transferReviewOrder\.order_id.*body\.data\.job_ids/);
  assert.match(sales, /status === "waiting" \|\| status === "pending" \|\| status === "printing"\) return/);
  const ui = read("apps/backoffice-web/src/components/pos/pos118-checkout-print-progress.tsx");
  assert.match(ui, /if \(!enabled \|\| !attempt\) return/);
  assert.match(ui, /\(status === "pending" \|\| lastDrawerStatus === "pending"\) && wakes < MAX_WAKES/);
  assert.match(ui, /const MAX_WAKES = 5/);
  assert.match(ui, /const WAKE_GAP_MS = 2500/);
  assert.match(ui, /now - lastWakeAt >= WAKE_GAP_MS/);
  assert.match(ui, /const MAX_WAIT_MS = 24000/);
  assert.match(ui, /controller\?\.abort\(\)/);
  assert.match(ui, /credentials: "include"/);
  assert.doesNotMatch(ui, /method: "POST"|\/api\/pos\/payments|\/reprint/);
});

test("single POS-118 printer reports queued/ACK, disabled alternate or foreign profile is unknown", () => {
  assert.deepEqual(POS118_PRINT_PROFILE_IDS, [POS118_PRINT_SCOPE.printer_id]);
  const [main] = POS118_PRINT_PROFILE_IDS;
  const disabled = "02ee72c8-083f-4c6c-a101-2acddd6b5a5a";
  const j = (id, status, printer_id, copy_count = 1) => ({ id, status, printer_id, copy_count });
  assert.equal(getPos118ProfilePrintStatus([j("one", "pending", main)], null), "pending");
  assert.equal(getPos118ProfilePrintStatus([j("one", "printed", main)], ["one"]), "sent");
  assert.equal(getPos118ProfilePrintStatus([j("one", "printed", main, 2)], null), "waiting");
  assert.equal(getPos118ProfilePrintStatus([j("one", "printed", main, 2), j("two", "printed", disabled, 2)], null), "unknown");
  assert.equal(getPos118ProfilePrintStatus([j("one", "printed", disabled)], null), "unknown");
  assert.equal(getPos118ProfilePrintStatus([j("one", "pending", main), j("two", "printed", disabled)], null), "unknown");
  assert.equal(getPos118ProfilePrintStatus([j("one", "printed", "foreign")], null), "unknown");
  assert.equal(getPos118ProfilePrintStatus([j("one", "pending", null)], null), "unknown");
  assert.equal(getPos118ProfilePrintStatus([], null), "waiting");
});


test("drawer status is a scoped command-only acknowledgement, not evidence that it opened", () => {
  assert.equal(getPos118DrawerCommandStatus([]), "waiting");
  assert.equal(getPos118DrawerCommandStatus([{command_status:"queued"}]), "pending");
  assert.equal(getPos118DrawerCommandStatus([{command_status:"sent"}]), "sent");
  assert.equal(getPos118DrawerCommandStatus([{command_status:"failed"}]), "failed");
  assert.equal(getPos118DrawerCommandStatus([{command_status:"other"}]), "unknown");
  assert.equal(getPos118DrawerCommandStatus([{command_status:"sent"},{command_status:"sent"}]), "unknown");
  const api = read("apps/backoffice-web/src/app/api/pos/checkout-print-status/route.ts");
  assert.match(api, /if \(includeDrawer\)/);
  assert.match(api, /\(includeDrawer && document !== "receipt"\)/);
  const scoped = api.slice(api.indexOf('client.from("cash_drawer_events")'));
  for (const field of ["tenant_id","branch_id","session_id","user_id","shift_id","pos_device_id","order_id","trigger_source"]) {
    assert.ok(scoped.includes('.eq("' + field + '"'), field);
  }
  assert.match(scoped, /\.in\("printer_profile_id", \[\.\.\.POS118_PRINT_PROFILE_IDS\]\)/);
  assert.match(scoped, /\.limit\(2\)/);
  assert.doesNotMatch(scoped, /physical_status|payload_html|payload_json|\.insert\(|\.update\(/);
});

test("notice progress stays visible in active transfer modal before and after queue response; receipt and drawer are distinct", () => {
  const sales=read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  const modal=read("apps/backoffice-web/src/components/pos/pos-payment-modals.tsx");
  const ui=read("apps/backoffice-web/src/components/pos/pos118-checkout-print-progress.tsx");
  assert.match(sales,/pos118NoticeStatus=\{pos118NoticeDisplayEnabled && transferReviewOrder/);
  assert.match(sales,/pos118NoticeIcon=\{pos118NoticeDisplayEnabled\}/);
  assert.match(sales,/const pos118NoticeDisplayEnabled = !retailWholesale && isPos118PrintScope\(/);
  assert.match(sales,/usePos118CheckoutPrint\(pos118NoticeDisplayEnabled, "notice"\)/);
  assert.match(modal,/data-pos118-notice-button=\{pos118NoticeIcon/);
  assert.match(modal,/aria-busy=\{pos118NoticeIcon \? paymentNoticeSubmitting/);
  assert.match(ui,/document === "receipt" && !hasPos118NativePrintBridge\(\)/);
  assert.doesNotMatch(sales,/document="notice" inline/);
  assert.match(sales,/preparingOrderNo=\{paymentNoticeSubmitting \? transferReviewOrder.order_no : null\}/);
  assert.match(sales,/current=\{pos118NoticePrint.visible\?\.attempt.orderId === transferReviewOrder.order_id \? pos118NoticePrint.visible : null\}/);
  assert.match(modal,/\{pos118NoticeStatus\}/);
  assert.match(ui,/return inline \? card : createPortal/);
  assert.match(ui,/6000/);
  assert.match(ui,/drawerExpected.*"receipt"/);
  assert.match(ui,/TERMINAL.has\(status\) && \(!lastDrawerStatus \|\| TERMINAL.has\(lastDrawerStatus\)\)/);
  assert.match(sales,/pos118ReceiptPrint.begin\(cashReviewOrder.order_id, cashReviewOrder.order_no, undefined, cashDrawerConfigured\)/);
  assert.match(sales,/command_queued === true/);
  assert.match(sales,/cashDrawerAttemptRef.current === drawerAttempt/);
  assert.match(ui,/กรุณาตรวจว่ากระดาษออกครบ/);
});

test("drawer illustration shows closed and sliding states only in the POS-118 or exact Suphalak Windows scope; no physical claim", () => {
  const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  const panel = read("apps/backoffice-web/src/components/pos-ui/pos-payment-panel.tsx");
  const ui = read("apps/backoffice-web/src/components/pos/pos118-checkout-print-progress.tsx");
  assert.match(ui, /export function Pos118DrawerIllustration/);
  assert.match(ui, /data-pos118-drawer-illustration=\{phase\}/);
  assert.match(ui, /phase === "sending" \|\| phase === "sent"/);
  assert.match(ui, /prefers-reduced-motion: no-preference/);
  assert.match(ui, /pos118DrawerSlide/);
  assert.match(sales, /const suphalakDrawerVisualEnabled = retailWholesale && isSuphalakCounterScope\(posScope\.tenantId, posScope\.branchId\) && devicePolicy\?\.code === "0001985" && hasLocalWindowsPrintBridge\(\);/);
  assert.match(sales, /const drawerIllustrationEnabled = pos118CheckoutPrintEnabled \|\| suphalakDrawerVisualEnabled;/);
  assert.match(sales, /cashDrawerIcon=\{drawerIllustrationEnabled \? <Pos118DrawerIllustration/);
  assert.match(sales, /const observeQueued = pos118CheckoutPrintEnabled && body\.data\?\.command_queued === true/);
  assert.match(sales, /if \(observeQueued\) wakeNativePrintAgent\(\);/);
  assert.match(sales, /serverCashDrawerOnly=\{pos118CheckoutPrintEnabled\}/);
  assert.match(panel, /serverCashDrawerOnly = false/);
  assert.match(panel, /if \(!serverCashDrawerOnly\) \{\s*const openedViaLocalBridge/);
  assert.match(sales, /cashDrawerModal.status === "opening" && !drawerIllustrationEnabled/);
  assert.match(sales, /โปรดตรวจเก๊ะจริง/);
  assert.match(ui, /โปรดตรวจว่าเก๊ะเปิดจริง/);
});

test("manual drawer polling observes only the authenticated event and does not replay", () => {
  const api = read("apps/backoffice-web/src/app/api/pos/checkout-print-status/route.ts");
  const sales = read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
  const start = api.indexOf('if (document === "drawer")');
  const end = api.indexOf('const ids = params.getAll', start);
  assert.ok(start >= 0 && end > start);
  const manual = api.slice(start,end);
  for (const field of ["id","tenant_id","branch_id","session_id","user_id","shift_id","pos_device_id","trigger_source"]) assert.ok(manual.includes('.eq("' + field + '"'), field);
  assert.match(manual,/POS118_UUID.test\(eventId\)/);
  assert.doesNotMatch(manual,/\|\| !session\.shift_id/);
  assert.match(manual,/session\.shift_id\s*\? manualQuery\.eq\("shift_id", session\.shift_id\)\s*:\s*manualQuery\.is\("shift_id", null\)/);
  assert.match(manual,/\.eq\("trigger_source", "manual"\)/);
  assert.match(manual,/\.in\("printer_profile_id", \[\.\.\.POS118_PRINT_PROFILE_IDS\]\)/);
  assert.doesNotMatch(manual,/physical_status|payload_html|\.insert\(|\.update\(/);
  assert.match(sales,/observeQueued.*POS118_UUID.test\(eventId\)/);
  const observer = sales.slice(sales.indexOf("// Observe only the command returned by this manual POST."),sales.indexOf("const refreshCashDrawerReadiness"));
  assert.match(observer,/document: "drawer", event_id: eventId/);
  assert.match(observer,/cashDrawerAttemptRef.current !== attempt/);
  assert.match(sales,/deadline: now \+ 24000/);
  assert.match(observer,/const deadline = observation.deadline/);
  assert.doesNotMatch(observer,/method: "POST"|openCashDrawerManually\(/);
});
