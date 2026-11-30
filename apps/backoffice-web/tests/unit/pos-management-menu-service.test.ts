import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({from:vi.fn(),qa:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/supabase-admin",()=>({getSupabaseServiceClient:()=>({from:mocks.from})}));
vi.mock("@/lib/server/internal-it-test-store",()=>({getInternalItTestMode:mocks.qa}));
import {isPosManagementMenuAllowed} from "../../src/lib/server/pos-menu-policy-service";
function setup(code:string,overrides:Record<string,boolean>,policyError=false){
 const calls:Array<[string,string,unknown]>=[];
 mocks.from.mockImplementation((table:string)=>{
  const data=table==="tenant_subscription_contracts"?{package_id:"plan"}:table==="subscription_packages"?{code}:Object.entries(overrides).map(([menu_key,is_enabled])=>({menu_key,is_enabled}));
  const result={data,error:table==="tenant_pos_menu_policies"&&policyError?{message:"unavailable"}:null};
  const q={select:()=>q,eq:(key:string,value:unknown)=>{calls.push([table,key,value]);return q;},order:()=>q,limit:()=>q,maybeSingle:async()=>result,then:(resolve:(r:typeof result)=>unknown)=>Promise.resolve(result).then(resolve)};
  return q;
 });
 return calls;
}
describe("server CUSTOM management authorization",()=>{
 beforeEach(()=>{vi.clearAllMocks();mocks.qa.mockResolvedValue(null);});
 it("reads tenant-scoped grants fresh and denies a previously enabled child after revocation",async()=>{
  const policy={"main.settings":true,"settings.taxes":true};
  const calls=setup("custom",policy);
  expect(await isPosManagementMenuAllowed("tenant-a","settings.taxes")).toBe(true);
  policy["settings.taxes"]=false;
  expect(await isPosManagementMenuAllowed("tenant-a","settings.taxes")).toBe(false);
  expect(calls.filter(x=>x[0]==="tenant_pos_menu_policies")).toEqual([["tenant_pos_menu_policies","tenant_id","tenant-a"],["tenant_pos_menu_policies","tenant_id","tenant-a"]]);
 });
 it("does not allow an explicit child under a denied parent or a CRM alias",async()=>{
  setup("custom",{"main.settings":false,"settings.taxes":true});
  expect(await isPosManagementMenuAllowed("tenant-a","settings.taxes")).toBe(false);
  setup("custom",{"main.settings":true,"settings.crm_taxes":true});
  expect(await isPosManagementMenuAllowed("tenant-a","settings.taxes")).toBe(false);
 });
 it("keeps ordinary package writes governed by their existing checks and rejects missing tenant",async()=>{
  setup("business",{"settings.taxes":false});
  expect(await isPosManagementMenuAllowed("tenant-b","settings.taxes")).toBe(true);
  expect(await isPosManagementMenuAllowed(null,"settings.taxes")).toBe(false);
 });
 it("fails closed when the policy store cannot be read",async()=>{
  setup("custom",{},true);
  await expect(isPosManagementMenuAllowed("tenant-a","settings.taxes")).rejects.toThrow("pos_menu_policy_lookup_failed");
 });
});
