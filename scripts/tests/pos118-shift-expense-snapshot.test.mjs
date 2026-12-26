import assert from "node:assert/strict";
import { test } from "node:test";
import { readPos118ExpenseSnapshot,shiftExpectedCashAfterExpenses,readScopedPos118ExpenseSnapshot,resolveScopedPos118HistoryCutoff } from "../../apps/backoffice-web/src/lib/pos/pos118-expense-snapshot.ts";
import { calculateShiftSalesSummary,shiftCompletedOrderIds } from "../../apps/backoffice-web/src/lib/pos-shift-sales-summary.ts";

test("POS118 shift snapshot subtracts expenses exactly once, without changing legacy totals",()=>{
  const metadata={pos118_expense_close_v1:{gross_cash:300,expense_total:35.50,net_cash:264.50,cutoff_at:"2026-12-25T20:00:00+07:00"}};
  assert.equal(shiftExpectedCashAfterExpenses(metadata,300),264.50);
  assert.equal(shiftExpectedCashAfterExpenses(null,300),300);
  assert.equal(shiftExpectedCashAfterExpenses({pos118_expense_close_v1:{...metadata.pos118_expense_close_v1,net_cash:299}},300),300);
  assert.equal(readPos118ExpenseSnapshot({pos118_expense_close_v1:{...metadata.pos118_expense_close_v1,expense_total:-35.50}}),null);
});

test("POS118 authoritative cutoff includes a manual post-midnight payment, while other scopes retain legacy windows",()=>{
  const row={tenant_id:"81c69db0-930a-4312-9319-80fcf61b4449",branch_id:"98845064-c288-42ad-bf7c-80185e40c90b",
    device_code:"POS-118",status:"closed",metadata:{pos118_expense_close_v1:{gross_cash:300,expense_total:25,net_cash:275,
      cutoff_at:"2026-12-26T00:10:00+07:00"}}};
  const snapshot=readScopedPos118ExpenseSnapshot(row);
  assert.ok(snapshot);
  const openedAt="2026-12-25T08:00:00+07:00";
  const orders=[{id:"o",status:"completed",total_amount:200,grand_total:200,created_at:"2026-12-25T22:00:00+07:00"}];
  const payments=[{order_id:"o",method:"cash",amount:200,status:"paid",created_at:"2026-12-26T00:05:00+07:00"}];
  const endAt=new Date(snapshot.cutoff_at);
  assert.equal(calculateShiftSalesSummary({orders,payments,openedAt,endAt}).cash_total,200);
  assert.deepEqual(shiftCompletedOrderIds(orders,openedAt,endAt),["o"]);
  assert.equal(calculateShiftSalesSummary({orders,payments,openedAt,endAt:new Date("2026-12-25T23:59:59.999+07:00")}).cash_total,0);
  for(const other of [{tenant_id:"other"},{branch_id:"other"},{device_code:"POS-119"},{status:"open"}]){
    assert.equal(readScopedPos118ExpenseSnapshot({...row,...other}),null);
  }
});


test("open POS118 manual reconciliation includes after-midnight tender as of one request; scope and finalized cutoff stay isolated",()=>{
  const openedAt="2026-12-25T08:00:00+07:00";
  const asOf=new Date("2026-12-26T00:10:00+07:00");
  const shift={tenant_id:"81c69db0-930a-4312-9319-80fcf61b4449",branch_id:"98845064-c288-42ad-bf7c-80185e40c90b",device_code:"POS-118",status:"open",metadata:null};
  const endAt=resolveScopedPos118HistoryCutoff(shift,asOf);
  assert.equal(endAt,asOf);
  const orders=[{id:"o",status:"completed",total_amount:200,grand_total:200,created_at:"2026-12-26T00:04:00+07:00"}];
  const payments=[{order_id:"o",method:"cash",amount:200,status:"paid",created_at:"2026-12-26T00:05:00+07:00"},
    {order_id:"o",method:"cash",amount:50,status:"paid",created_at:"2026-12-26T00:11:00+07:00"}];
  assert.equal(calculateShiftSalesSummary({orders,payments,openedAt,endAt}).cash_total,200);
  for(const outside of [{tenant_id:"other"},{branch_id:"other"},{device_code:"POS-119"},{status:"closed"}])
    assert.equal(resolveScopedPos118HistoryCutoff({...shift,...outside},asOf),null);
  const cutoff="2026-12-26T00:07:00+07:00";
  const closed={...shift,status:"closed",metadata:{pos118_expense_close_v1:{gross_cash:300,expense_total:25,net_cash:275,cutoff_at:cutoff}}};
  assert.equal(resolveScopedPos118HistoryCutoff(closed,asOf).toISOString(),new Date(cutoff).toISOString());
});
