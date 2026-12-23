import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read=path=>readFileSync(new URL("../../"+path,import.meta.url),"utf8");
const sales=read("apps/backoffice-web/src/components/pos/pos-sales-module.tsx");
const modal=read("apps/backoffice-web/src/components/pos/pos-payment-modals.tsx");
test("POS-118 print progress is scoped to the exact current order and native bridge",()=>{
 assert.match(sales,/pos118CheckoutPrintEnabled = !retailWholesale && isPos118PrintScope/);
 assert.match(sales,/pos118NoticeStatus=\{pos118CheckoutPrintEnabled && transferReviewOrder && pos118NoticePrint.current\?\.attempt.orderId === transferReviewOrder.order_id \? pos118NoticePrint.current.status : null\}/);
 assert.match(modal,/pos118ExactCash && !paymentNoticeError && \(paymentNoticeSubmitting \|\| pos118NoticeStatus\)/);
 assert.match(modal,/role="status" aria-live="polite"/);
 assert.match(modal,/pos118NoticeStatus === "sent"/);
 assert.match(modal,/Printer acknowledged\. Verify the paper\./);
});
test("payment notice continues preventing duplicate requests and uncertain physical replay",()=>{
 assert.match(sales,/paymentNoticeRequestInFlightRef.current\) return/);
 assert.match(sales,/status === "waiting" \|\| status === "pending" \|\| status === "printing"/);
 assert.match(sales,/\(status === "failed" \|\| status === "unknown"\) && !window.confirm/);
 assert.match(modal,/disabled=\{transferSubmitting \|\| paymentNoticeSubmitting \|\| noticeWaiting\}/);
});
test("drawer command feedback stays visible only for POS-118; ACK is not physical opening",()=>{
 assert.match(sales,/setCashDrawerModal\(\{ open: true, status: "opening", message: text.openingCashDrawer \}\)/);
 assert.match(sales,/if \(!pos118CheckoutPrintEnabled\) window.setTimeout\(\(\) => setCashDrawerModal/);
 assert.match(sales,/Command sent\. Please verify the drawer physically opened\./);
 assert.match(sales,/pos118CheckoutPrintEnabled \? \(\s*<div aria-hidden="true" className="flex justify-center py-3 text-slate-700">\s*<svg/);
 assert.match(sales,/if \(cashDrawerOpening \|\| cashDrawerCoolingDown\) return/);
});
