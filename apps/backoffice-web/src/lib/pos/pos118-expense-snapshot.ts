export type Pos118ExpenseSnapshot={expense_total:number;gross_cash:number;net_cash:number;cutoff_at:string};
export function readPos118ExpenseSnapshot(metadata:unknown):Pos118ExpenseSnapshot|null{
  if(!metadata||typeof metadata!=="object"||!("pos118_expense_close_v1" in metadata))return null;
  const v=metadata.pos118_expense_close_v1;
  if(!v||typeof v!=="object")return null;
  const r=v as Record<string,unknown>;
  if(typeof r.expense_total!=="number"||typeof r.gross_cash!=="number"||typeof r.net_cash!=="number"||typeof r.cutoff_at!=="string"||
    !Number.isFinite(r.expense_total)||r.expense_total<0||!Number.isFinite(r.gross_cash)||!Number.isFinite(r.net_cash)||
    Math.abs(r.gross_cash-r.expense_total-r.net_cash)>0.005||!Number.isFinite(Date.parse(r.cutoff_at)))return null;
  return {expense_total:r.expense_total,gross_cash:r.gross_cash,net_cash:r.net_cash,cutoff_at:r.cutoff_at};
}
export function shiftExpectedCashAfterExpenses(metadata:unknown,legacyExpected:number):number{
  return readPos118ExpenseSnapshot(metadata)?.net_cash??legacyExpected;
}

/** Use only server-read, finalized rows in the exact expense-ledger scope.
 * The persisted cutoff may be later than the request's closed_at or midnight:
 * it was sampled under the same row lock as tender reconciliation. */
export function readScopedPos118ExpenseSnapshot(shift:{
  tenant_id:unknown;branch_id:unknown;device_code:unknown;status:unknown;metadata:unknown;
}):Pos118ExpenseSnapshot|null {
  if(shift.tenant_id!=="81c69db0-930a-4312-9319-80fcf61b4449"||
    shift.branch_id!=="98845064-c288-42ad-bf7c-80185e40c90b"||
    shift.device_code!=="POS-118"||shift.status!=="closed")return null;
  return readPos118ExpenseSnapshot(shift.metadata);
}
