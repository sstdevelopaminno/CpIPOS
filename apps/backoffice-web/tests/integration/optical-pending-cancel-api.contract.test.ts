import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const source=readFileSync(new URL("../../src/app/api/pos/optical/pending-recovery/[orderId]/cancel/route.ts",import.meta.url),"utf8");
describe("Optical pending cancellation API candidate",()=>{
 it("defaults to disabled and validates current server session before any mutation",()=>{
  for(const x of ['requirePosSession()','requirePermission(scope,"sales:list:view")','requirePermission(scope,"sale:create")','requirePermission(scope,"shift:close")','process.env.OPTICAL_PENDING_RECOVERY_V1_ENABLED!=="true"','origin!==new URL(request.url).origin','getOpticalShiftUiPolicy(tenantId)','requireActiveShift(scope)','body.confirm_no_external_tender!==true'])expect(source).toContain(x);
  expect(source.indexOf('OPTICAL_PENDING_RECOVERY_V1_ENABLED')).toBeLessThan(source.indexOf('db.rpc('));
 });
 it("calls only the scoped atomic candidate; no direct financial mutation or fallback",()=>{
  expect(source).toContain('db.rpc("optical_cancel_unpaid_pending_v1"');
  expect(source).toContain('p_tenant_id:tenantId,p_branch_id:branchId,p_shift_id:shift.id,p_order_id:orderId');
  expect(source).toContain('p_actor:scope.session.user_id');
  expect(source).not.toMatch(/\.update\(|\.delete\(|\.insert\(|cancel_queued_pos_order_and_restore_stock_tx/);
  expect(source).toContain('result?.order_id!==orderId');
  expect(source).toContain('invalidatePosSalesListCacheForScope({tenantId,branchId})');
 });
});
