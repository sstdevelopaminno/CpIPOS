import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("Optical overdue reminder recovery",()=>{
  it("reads pending orders only from the authenticated and authorized Optical shift",()=>{
    const route=read("app/api/pos/optical/shift-close-blockers/route.ts");
    for(const expected of ['requirePermission(scope,"shift:close")','requireActiveShift(scope)','if(!policy.enabled)','business_shift_mode!=="optical_daily"','.eq("tenant_id",scope.session.tenant_id).eq("branch_id",scope.session.branch_id)','.eq("shift_id",shift.id).not("status","in","(completed,cancelled)")','.limit(5)'])expect(route).toContain(expected);
    expect(route).not.toMatch(/\.update\(|\.delete\(|\.insert\(|\.rpc\(/);
  });
  it("exposes the recovery action before attempting a close, only for Optical",()=>{
    const ui=read("components/pos/pos-shift-cycle-guard-core.tsx");
    expect(ui).toContain('const opticalPendingShiftId=opticalPolicy?.enabled && phase!=="on_time"');
    expect(ui).toContain('result?.shift_id!==opticalPendingShiftId');
    expect(ui).toContain('verifiedOpticalPending?.blockers??[]');
    expect(ui).toContain('กลับไปจัดการบิลค้าง (5 นาที)');
    expect(ui).toContain('opticalPolicy?.enabled===true && (hasPendingCloseBlockers || (!verifiedOpticalPending && !opticalPendingFailed))');
    expect(ui).toContain('const hasOpenBillBlockers = shiftBlockerCode === "shift_has_open_bills" && shiftBlockers.length > 0;');
    expect(ui).toContain('const canClearOpenBills = !hasOpenBillBlockers &&');
    expect(ui).toContain('const allowClearOpenBills = canClearOpenBills && !opticalPolicy?.enabled;');
    expect(ui).toContain('setShiftBlockerCode(previous=>previous==="shift_has_open_bills"?null:previous)');
    expect(ui).toContain('if(opticalPolicy?.enabled)return;');
    expect(ui).toContain('await closeShift(parsed, approvalPin, !opticalPolicyRef.current?.enabled)');
  });
});
