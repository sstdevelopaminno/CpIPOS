import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {POS118_INGREDIENT_PRICE_SCOPE as target} from "../../apps/backoffice-web/src/lib/pos118/ingredient-price-scope.ts";
const src=new URL("../../apps/backoffice-web/src/lib/pos118/shift-close-contract.ts",import.meta.url);
const code=stripTypeScriptTypes(readFileSync(src,"utf8")).replace('"./ingredient-price-scope"',JSON.stringify(new URL("./ingredient-price-scope.ts",src).href));
const {parsePos118CloseSnapshot,readPos118ClosedSnapshot,pos118CloseMetrics}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
const id="00000000-0000-0000-0000-000000000031";
const snap={version:1,shift_id:id,order_count:2,cancelled_order_count:0,gross_sales_satang:6700,gross_cash_satang:5500,gross_transfer_satang:1200,refund_cash_satang:2500,net_sales_satang:4200,net_cash_satang:3000,opening_cash_satang:10000,expected_cash_satang:13000};
test("scoped close snapshot reconciles original gross receipts, actual refund outflow, net cash and opening",()=>{
 assert.deepEqual(parsePos118CloseSnapshot(snap,id),snap);
 assert.deepEqual(pos118CloseMetrics(snap),{order_count:2,cancelled_order_count:0,sales_total:67,cash_total:30,transfer_total:12,gross_cash_total:55,refund_cash_total:25,net_sales_total:42});
 for(const patch of [{refund_cash_satang:2499},{expected_cash_satang:13001},{net_cash_satang:3001},{net_sales_satang:4201},{gross_sales_satang:6701},{opening_cash_satang:null},{gross_cash_satang:5500.1},{cancelled_order_count:3},{shift_id:"other"}])
  assert.throws(()=>parsePos118CloseSnapshot({...snap,...patch},id));
});
test("closed snapshot recognized only for exact branch/device and closed state",()=>{
 const shift={id,...target,status:"closed",metadata:{pos118_close_snapshot_v1:snap}};
 assert.deepEqual(readPos118ClosedSnapshot(shift),snap);
 for(const patch of [{tenant_id:"another"},{branch_id:"another"},{device_code:"POS-OTHER"},{status:"open"}])assert.equal(readPos118ClosedSnapshot({...shift,...patch}),null);
 assert.equal(readPos118ClosedSnapshot({...shift,metadata:{}}),null);
 assert.throws(()=>readPos118ClosedSnapshot({...shift,metadata:{pos118_close_snapshot_v1:{...snap,expected_cash_satang:1}}}));
});
test("close route passes authentic preview before update, uses committed snapshot, never overwrites net close cash",()=>{
 const route=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/shifts/close/route.ts",import.meta.url),"utf8");
 for(const needle of ['pos118ExclusiveTakeawayCandidateEnabled()&&isPos118TakeawayTarget(scope)','rpc("pos118_shift_close_preview_v1",{p_session:scope.session.id})','pos118_close_snapshot_v1:pos118Snapshot','parsePos118CloseSnapshot(metadata?.pos118_close_snapshot_v1,shift.id)','const closeTotalsUpdate = pos118Snapshot || recyclingShift || opticalPolicy.enabled','pos118Snapshot?pos118CloseMetrics(pos118Snapshot):{}'])
  assert.ok(route.includes(needle),needle);
 assert.ok(route.indexOf('rpc("pos118_shift_close_preview_v1"')<route.indexOf('const { data: closedShift'));
});

test("thermal receipts show gross, refund and net separately only for scoped snapshot input",async()=>{
 const {renderRwShiftSlip}=await import("../../apps/backoffice-web/src/lib/printing/rw-thermal-layout.ts");
 const input={paper:80,kind:"close",branchName:"Synthetic",shiftId:id,openedAt:null,closedAt:null,openingCash:100,expectedCash:130,actualCash:130,orderCount:2,salesTotal:67,cashTotal:30,transferTotal:12,cashCounted:true};
 const ordinary=renderRwShiftSlip(input);
 assert.ok(!ordinary.includes("คืนเงินสด")&&!ordinary.includes("เงินสดสุทธิ"));
 const candidate=renderRwShiftSlip({...input,grossCashTotal:55,refundCashTotal:25,netSalesTotal:42});
 for(const needle of ["เงินสดรับก่อนคืน","55.00","คืนเงินสด","25.00","ยอดขายหักคืนเงิน","42.00","เงินสดสุทธิ","30.00","130.00"])assert.ok(candidate.includes(needle),needle);
});
test("history preview and print derive from authoritative scoped snapshot, not client amounts",()=>{
 const history=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/shifts/history/route.ts",import.meta.url),"utf8");
 const print=readFileSync(new URL("../../apps/backoffice-web/src/lib/printing/routed-print-service.ts",import.meta.url),"utf8");
 assert.ok(history.includes("pos118ExclusiveTakeawayCandidateEnabled()&&isPos118TakeawayTarget(scope)"));
 assert.ok(history.includes('rpc("pos118_shift_close_preview_v1",{p_session:scope.session.id})'));
 assert.ok(history.includes("readPos118ClosedSnapshot(shift)"));
 assert.ok(history.includes("snapshot?pos118CloseMetrics(snapshot)"));
 assert.ok(print.includes("readPos118ClosedSnapshot(shift)"));
 assert.ok(print.includes("rwSummary={...pos118CloseMetrics(pos118Snapshot),cutoffAt:shift.closed_at}"));
 assert.ok(print.includes("refundCashTotal:pos118Snapshot.refund_cash_satang/100"));
 // The common close caller retains its ordinary time-windowed list.
 // Snapshot-specific renderer discards that advisory list and re-reads every
 // completed order on the immutable physical shift (including cross-midnight).
 const close=readFileSync(new URL("../../apps/backoffice-web/src/app/api/pos/shifts/close/route.ts",import.meta.url),"utf8");
 assert.ok(close.includes("completedOrderIds:shiftCompletedOrderIds(orders,shift.opened_at,shiftSummaryEndAt)"));
 assert.ok(print.includes("completedOrderIds=undefined;"));
 assert.ok(print.includes('const completedIds = pos118Snapshot\n      ? (orderPage.data??[]).filter(o=>o.status==="completed").map(o=>o.id)\n      : completedOrderIds ?? shiftCompletedOrderIds'));
 assert.ok(print.includes("completedOrderIds ?? shiftCompletedOrderIds(orderPage.data??[],shift.opened_at,endAt)"));

});
