import {describe,it,expect,vi,beforeEach} from "vitest";
import {readFileSync} from "node:fs";
const m=vi.hoisted(()=>({from:vi.fn(),select:vi.fn(),eq:vi.fn(),maybeSingle:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:()=>({from:m.from})}));
import {rwInventoryBranchFenced} from "@/lib/server/rw-inventory-write-fence";
const read=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
beforeEach(()=>{
 vi.resetAllMocks();
 const builder={select:m.select,eq:m.eq,maybeSingle:m.maybeSingle};
 m.from.mockReturnValue(builder);m.select.mockReturnValue(builder);m.eq.mockReturnValue(builder);
});
describe("RW enrolled inventory write fence",()=>{
 it("uses exact server-side tenant and branch scope",async()=>{
  m.maybeSingle.mockResolvedValue({data:{branch_id:"branch-a"},error:null});
  expect(await rwInventoryBranchFenced("tenant-a","branch-a")).toBe(true);
  expect(m.from).toHaveBeenCalledWith("rw_live_branch_release");
  expect(m.eq.mock.calls).toEqual([["tenant_id","tenant-a"],["branch_id","branch-a"]]);
 });
 it("preserves the existing path for non-enrolled branches",async()=>{
  m.maybeSingle.mockResolvedValue({data:null,error:null});
  expect(await rwInventoryBranchFenced("tenant-b","branch-b")).toBe(false);
 });
 it("never treats an unavailable registry as permission to write",async()=>{
  m.maybeSingle.mockResolvedValue({data:null,error:{message:"unavailable"}});
  await expect(rwInventoryBranchFenced("tenant-a","branch-a")).rejects.toThrow("RW_INVENTORY_FENCE_UNAVAILABLE");
 });
 it("guards shared legacy catalog and stock adjustment before mutations independently of environment flags",()=>{
  const catalog=read("app/api/backoffice/catalog/route.ts"),stock=read("app/api/backoffice/stock/adjust/route.ts");
  const start=catalog.indexOf("if (await rwInventoryBranchFenced(auth.tenantId!, scopedBranchId))");
  expect(start).toBeGreaterThan(-1);
  expect(start).toBeLessThan(catalog.indexOf("// RW category writes"));
  expect(catalog.slice(start,catalog.indexOf("// RW category writes"))).not.toContain("process.env");
  expect(catalog.slice(start,catalog.indexOf("// RW category writes"))).toContain('strictWrite: true');
  expect(stock.indexOf("if (await rwInventoryBranchFenced(auth.tenantId, auth.branchId))")).toBeLessThan(stock.indexOf("const result = await executeStockAdjustmentTransaction"));
  expect(stock).toContain("RW_LEGACY_STOCK_WRITE_DISABLED");
  for(const source of [catalog,stock])expect(source).toContain("RW_INVENTORY_FENCE_UNAVAILABLE");
 });
});
