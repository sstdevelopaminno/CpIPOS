import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
const src=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("Optical active shift pending sales visibility",()=>{
 it("uses the same nonterminal orders predicate and never mutates a live bill",()=>{
  const route=src("app/api/pos/optical/shift-close-blockers/route.ts");
  const close=src("app/api/pos/shifts/close/route.ts");
  for(const s of [route,close])expect(s).toContain('.eq("shift_id",shift.id).not("status","in","(completed,cancelled)")');
  expect(route).toContain('.eq("tenant_id",tenantId).eq("branch_id",branchId)');
  expect(route).toContain("query.range((page-1)*size,page*size-1)");
  expect(route).toContain('payments!payments_order_id_fkey(id)');
  expect(route).toContain('pos_payment_intents');
  expect(route).toContain('transfer_payment_verifications');
  expect(route).toContain('if(intents.error)');
  expect(route).toContain("can_pay_cash:eligible&&cashWithinDay");
  expect(route).toContain("Date.now()<cashDay.cutoffAt.getTime()");
  expect(route).not.toMatch(/\.update\(|\.delete\(/);
  expect(route).not.toContain(".rpc(");
  const cancel=src("app/api/pos/optical/shift-close-blockers/cancel/route.ts");
  expect(cancel).toContain('db.rpc("optical_cancel_unpaid_shift_bill_tx"');
  expect(cancel).not.toContain('db.rpc("cancel_queued_pos_order_and_restore_stock_tx"');
 });
 it("keeps a touch-friendly direct menu link and fresh pending check independent of cached history",()=>{
  expect(src("components/pos-preview/pos-staff-menu.tsx")).toContain("sales-list?pending_bills=1#optical-pending-bills");
  const panel=src("components/pos/optical-pending-bills-panel.tsx");
  expect(panel).toContain("shift-close-blockers?workspace=1&page=");
  expect(panel).toContain("payment_evidence");
  expect(panel).toContain("data&&data.count===0");
  expect(panel).toContain("cpipos-pos-alerts-refresh");
  expect(panel).toContain('method:"POST"');
  expect(panel).toContain('confirmed_no_funds:true');
  expect(panel).toContain('action="cancel_bill"');
 });
});
