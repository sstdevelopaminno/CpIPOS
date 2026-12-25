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
