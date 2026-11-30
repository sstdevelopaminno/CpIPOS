import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("RW bulk branch selection",()=>{
 it("reuses the selected branch view and confirms before discarding unsaved data",()=>{
  const s=read("components/pos-preview/rw-bulk-catalog-entry.tsx");
  expect(s).toContain('view:"bulk-add"');
  expect(s).toContain("branchOptions.some(b=>b.id===nextBranchId)");
  expect(s).toContain("changed&&!saved&&!window.confirm");
  expect(s).toContain("localCategories.length>0");
  expect(s).toContain("branchPending");
  expect(s).not.toContain("ยังไม่ได้เปิดสิทธิ์บันทึกสินค้าหลายรายการของสาขานี้");
 });
 it("remounts the draft and loads branch-scoped categories using server-authorized membership",()=>{
  const s=read("app/preview/pos/stock/page.tsx");
  expect(s).toContain("key={selectedBranchId}");
  expect(s).toContain("bulkBranchOptions=allBranches.filter");
  expect(s).toContain('row.role==="owner"||row.role==="manager"');
  expect(s).toContain('.from("product_categories").select("name").eq("tenant_id",auth.tenantId!).eq("branch_id",selectedBranchId)');
  expect(s).toContain("selectedBranchId===auth.branchId");
 });
 it("does not remove catalogue save gates or permit posting to a different branch session",()=>{
  const s=read("components/pos-preview/rw-bulk-catalog-entry.tsx");
  expect(s).toContain("!enabled||branchId!==sessionBranchId||nextBranchId!==branchId");
  const api=read("app/api/backoffice/rw-catalog/bulk/route.ts");
  expect(api).toContain("c.branchId!==a.branchId");
  expect(api).toContain("RW_BULK_CATALOG_ENABLED");
 });
});
