/** Reconciled shifts have immutable close-time totals. Never fall back to mutable sales for a corrupt snapshot. */
export function readOpticalClosedShiftSnapshot(a:{metadata:Record<string,unknown>;shiftId:string;currency:"LAK"|"THB";openingCash:number|null;expectedCash:number|null}){
 const m=a.metadata;
 if(m.optical_manual_reconcile_version===undefined&&m.optical_manual_reconciliation===undefined)return null;
 const value=m.optical_manual_reconciliation;
 if(m.optical_manual_reconcile_version!==1||!value||typeof value!=="object"||Array.isArray(value))throw Error("optical_shift_snapshot_unavailable");
 const s=value as Record<string,unknown>;
 const number=(k:string)=>{const v=s[k];if(typeof v!=="number"||!Number.isFinite(v)||v<0)throw Error("optical_shift_snapshot_unavailable");return v;};
 const workCash=number("work_cash"),workTransfer=number("work_transfer"),legacySales=number("pos_sales"),legacyCash=number("pos_cash"),legacyTransfer=number("pos_transfer"),cancelled=number("cancelled_count");
 if(s.shift_id!==a.shiftId||s.currency!==a.currency||number("opening_cash")!==a.openingCash||number("expected_cash")!==a.expectedCash||number("pending_count")!==0||number("invalid_pos_count")!==0||number("invalid_work_count")!==0||!Number.isSafeInteger(cancelled))throw Error("optical_shift_snapshot_unavailable");
 return {workCash,workTransfer,legacySales,legacyCash,legacyTransfer,cancelled};
}
