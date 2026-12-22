import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({rpc:vi.fn(),feature:vi.fn()}));
vi.mock("@/lib/feature-gate",()=>({hasBranchFeature:m.feature}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:()=>({rpc:m.rpc})}));
import {catalogTargetAllowed,delegatedCatalogBranches,SUPHALAK_CATALOG_TENANT} from "@/lib/retail-wholesale/catalog-branch-scope";
const source="00000000-0000-4000-8000-000000000011",target="00000000-0000-4000-8000-000000000012",actor="00000000-0000-4000-8000-000000000031";
const auth={tenantId:SUPHALAK_CATALOG_TENANT,branchId:source,userId:actor,branchRole:"manager"};
beforeEach(()=>{m.rpc.mockReset();m.feature.mockReset();m.feature.mockResolvedValue(true);});
describe("Suphalak catalog-only delegation",()=>{
 it("preserves ordinary same-branch owner/manager behavior without delegation RPC",async()=>{
  await expect(catalogTargetAllowed({...auth,tenantId:"other"},source)).resolves.toBe(true);
  expect(m.rpc).not.toHaveBeenCalled();
  expect(m.feature).not.toHaveBeenCalled();
 });
 it.each(["owner","manager"])("checks the authenticated %s source and exact target against DB",async(branchRole)=>{
  m.rpc.mockResolvedValue({data:[source,target],error:null});
  await expect(catalogTargetAllowed({...auth,branchRole},target)).resolves.toBe(true);
  expect(m.rpc).toHaveBeenCalledWith("rw_catalog_delegate_branches_v1",{p_tenant:SUPHALAK_CATALOG_TENANT,p_source:source,p_actor:actor});
  expect(m.feature).toHaveBeenCalledExactlyOnceWith(SUPHALAK_CATALOG_TENANT,target,"stock_management");
 });
 it("blocks staff, unrelated tenant, malformed target, and missing actor",async()=>{
  for(const a of [{...auth,branchRole:"staff"},{...auth,tenantId:"other"},{...auth,userId:null}])await expect(catalogTargetAllowed(a,target)).resolves.toBe(false);
  await expect(catalogTargetAllowed(auth,"invalid")).resolves.toBe(false);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it("denies an otherwise delegated target with stock feature disabled or unavailable",async()=>{
  m.rpc.mockResolvedValue({data:[source,target],error:null});
  m.feature.mockResolvedValueOnce(false).mockRejectedValueOnce(Error("feature lookup failed"));
  await expect(catalogTargetAllowed(auth,target)).resolves.toBe(false);
  await expect(catalogTargetAllowed(auth,target)).resolves.toBe(false);
  expect(m.feature).toHaveBeenNthCalledWith(1,SUPHALAK_CATALOG_TENANT,target,"stock_management");
  expect(m.feature).toHaveBeenNthCalledWith(2,SUPHALAK_CATALOG_TENANT,target,"stock_management");
 });
 it("fails closed for absent/inactive targets, revoked authority, invalid data, or RPC exception",async()=>{
  m.rpc.mockResolvedValueOnce({data:[source],error:null}).mockResolvedValueOnce({data:[source,target],error:{message:"forbidden"}}).mockResolvedValueOnce({data:[target,5],error:null}).mockRejectedValueOnce(Error("network"));
  for(let i=0;i<4;i++)await expect(catalogTargetAllowed(auth,target)).resolves.toBe(false);
  expect(m.feature).not.toHaveBeenCalled();
 });
 it("does not offer a delegated branch to staff or other tenants",async()=>{
  await expect(delegatedCatalogBranches({...auth,branchRole:"staff"})).resolves.toEqual([]);
  await expect(delegatedCatalogBranches({...auth,tenantId:"other"})).resolves.toEqual([]);
  expect(m.rpc).not.toHaveBeenCalled();
 });
});
