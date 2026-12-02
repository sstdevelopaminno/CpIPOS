import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const source=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("Optical pending recovery inspection",()=>{
 it("uses authenticated current shift and branch, never mutates money",()=>{
  const s=source("app/api/pos/optical/pending-recovery/route.ts");
  for(const x of ['requirePermission(scope,"sales:list:view")','getOpticalShiftUiPolicy(scope.session.tenant_id)','requireActiveShift(scope)','business_shift_mode!=="optical_daily"','.eq("tenant_id",tenant).eq("branch_id",branch).eq("shift_id",shift.id)','.not("status","in","(completed,cancelled)")','size=20','evidence.count!==(evidence.data??[]).length'])expect(s).toContain(x);
  expect(s).not.toMatch(/\.update\(|\.delete\(|\.insert\(|\.rpc\(|optical_work_orders/);
 });
 it("provides bounded retry and explicitly distinguishes no payment record from no tender",()=>{
  const s=source("components/pos-preview/pos-optical-pending-recovery.tsx");
  expect(s).toContain("controller.abort()");
  expect(s).toContain("external tender remains unknown");
  expect(s).not.toContain('method:"POST"');
  expect(s).toContain('if(page>lastPage){setPage(lastPage);return;}');
  expect(s).toContain('page>0||data.count>data.size');
  expect(s).toContain('money(row.total,row.currency_code)');
  expect(s).toContain('money(row.paid_total,row.currency_code)');
  expect(s).toContain('Unknown currency');
  expect(s).not.toContain('data?.currency??');
  expect(source("app/api/pos/optical/pending-recovery/route.ts")).toContain('currency_code:typeof o.metadata?.currency_code==="string"');
  expect(source("components/pos-preview/pos-optical-basic-sales-history.tsx")).toContain("<PosOpticalPendingRecovery lang={lang} />");
 });
});
