import {describe,it,expect} from "vitest";
import {readOpticalClosedShiftSnapshot} from "@/lib/printing/optical-closed-shift-snapshot";
const snap={shift_id:"s",currency:"LAK",opening_cash:100,expected_cash:350,work_cash:200,work_transfer:75,pos_sales:80,pos_cash:50,pos_transfer:30,cancelled_count:1,pending_count:0,invalid_pos_count:0,invalid_work_count:0};
const input={metadata:{optical_manual_reconcile_version:1,optical_manual_reconciliation:snap},shiftId:"s",currency:"LAK" as const,openingCash:100,expectedCash:350};
describe("immutable Optical close slip snapshot",()=>{
 it("returns the saved cash and POS totals without access to current orders or payments",()=>{expect(readOpticalClosedShiftSnapshot(input)).toEqual({workCash:200,workTransfer:75,legacySales:80,legacyCash:50,legacyTransfer:30,cancelled:1});});
 it("only permits legacy fallback when no reconciliation marker or snapshot exists",()=>{expect(readOpticalClosedShiftSnapshot({...input,metadata:{}})).toBeNull();expect(()=>readOpticalClosedShiftSnapshot({...input,metadata:{optical_manual_reconcile_version:1}})).toThrow();});
 it.each([{shift_id:"wrong"},{currency:"THB"},{expected_cash:0},{pos_cash:null},{invalid_pos_count:1},{pending_count:1}])("fails closed on invalid snapshot %j",patch=>{expect(()=>readOpticalClosedShiftSnapshot({...input,metadata:{...input.metadata,optical_manual_reconciliation:{...snap,...patch}}})).toThrow("optical_shift_snapshot_unavailable");});
});
