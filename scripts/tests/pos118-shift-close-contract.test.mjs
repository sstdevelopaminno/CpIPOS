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
