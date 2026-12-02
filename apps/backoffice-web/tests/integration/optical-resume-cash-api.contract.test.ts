import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const source=readFileSync(new URL("../../src/app/api/pos/optical/pending-recovery/[orderId]/resume-cash/route.ts",import.meta.url),"utf8");
describe("Optical original-bill cash recovery candidate",()=>{
 it("keeps rollout disabled and checks scope, device and explicit tender",()=>{
  for(const x of ['process.env.OPTICAL_RESUME_CASH_V1_ENABLED!=="true"','requirePosSession()','requirePermission(scope,"sale:create")','requirePermission(scope,"receipts:view")','requireTenantFeature(tenantId,"core_pos_sales",branchId)','loadPosRuntimeDevicePolicyForSession(scope.session)','requireActiveShift(scope)','request.headers.get("x-idempotency-key")','body.confirm_cash_received!==true','p_expected_due:body.expected_due','p_session_id:scope.session.id'])expect(source).toContain(x);
  expect(source.indexOf('OPTICAL_RESUME_CASH_V1_ENABLED')).toBeLessThan(source.indexOf('db.rpc('));
 });
 it("has one scoped atomic call, never falls back or creates a new sale",()=>{
  expect(source).toContain('db.rpc("optical_resume_pending_cash_v1"');
  expect(source).toContain('p_tenant_id:tenantId,p_branch_id:branchId,p_shift_id:shift.id,p_order_id:orderId');
  expect(source).not.toMatch(/\.insert\(|\.update\(|\.delete\(|executeCompletePosPaymentTransaction/);
  expect(source).toContain('Number(result.total_paid)!==body.expected_due');
 });
});
