import assert from "node:assert/strict";
import { test } from "node:test";
import { readPos118ExpenseSnapshot,shiftExpectedCashAfterExpenses } from "../../apps/backoffice-web/src/lib/pos/pos118-expense-snapshot.ts";

test("POS118 shift snapshot subtracts expenses exactly once, without changing legacy totals",()=>{
  const metadata={pos118_expense_close_v1:{gross_cash:300,expense_total:35.50,net_cash:264.50,cutoff_at:"2026-12-25T20:00:00+07:00"}};
  assert.equal(shiftExpectedCashAfterExpenses(metadata,300),264.50);
  assert.equal(shiftExpectedCashAfterExpenses(null,300),300);
  assert.equal(shiftExpectedCashAfterExpenses({pos118_expense_close_v1:{...metadata.pos118_expense_close_v1,net_cash:299}},300),300);
  assert.equal(readPos118ExpenseSnapshot({pos118_expense_close_v1:{...metadata.pos118_expense_close_v1,expense_total:-35.50}}),null);
});
