import {readFileSync} from "node:fs";
import {describe,it,expect} from "vitest";
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("Optical mixed ledger and store-managed shift close",()=>{
 it("uses the same scoped reconciliation snapshot and never blocks merely for the existence of ordinary orders",()=>{
  const close=read("app/api/pos/shifts/close/route.ts");
  const preview=read("app/api/pos/optical/shift-reconciliation/route.ts");
  expect(close).toContain("readOpticalShiftReconciliation(sessionScope.tenantId,sessionScope.branchId,shift.id)");
  expect(close).not.toContain("This shift contains standard POS orders. Contact IT");
  expect(close).toContain("optical_manual_reconciliation:opticalSnapshot");
  expect(close).toContain("opticalSnapshot.invalid_pos_count>0");
  expect(close).toContain("shift_cash_variance_requires_manager");
  expect(preview).toContain('requirePermission(scope,"shift:close")');
  expect(preview).toContain('requireActiveShift(scope)');
 });
 it("uses fresh reconciled cash instead of showing a false zero in either close dialog",()=>{
  for(const p of ["components/pos/pos-shift-history-module.tsx","components/pos/pos-shift-cycle-guard-core.tsx"]){
   const ui=read(p);expect(ui).toContain("useOpticalShiftReconciliation");expect(ui).toContain("opticalSnapshot?.expected_cash");expect(ui).toContain("expectedVerified");expect(ui).toContain("reconciliation.refresh");
  }
 });
});
