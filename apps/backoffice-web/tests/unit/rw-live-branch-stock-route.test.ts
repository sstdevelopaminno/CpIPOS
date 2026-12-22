import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({auth:vi.fn(),feature:vi.fn(),targetFeature:vi.fn(),mode:vi.fn(),pin:vi.fn(),rate:vi.fn(),rpc:vi.fn(),from:vi.fn(),select:vi.fn(),eq:vi.fn(),maybeSingle:vi.fn()}));
vi.mock("@/lib/pos-api-auth",()=>({getPosApiAuthContext:m.auth}));
vi.mock("@/lib/pos-session-guard",()=>({PosGuardError:class extends Error{code="forbidden";status=403;}}));
vi.mock("@/lib/pos-api-feature-guard",()=>({requirePosApiFeature:m.feature,featureGateFail:()=>null}));
vi.mock("@/lib/feature-gate",()=>({hasBranchFeature:m.targetFeature}));
vi.mock("@/lib/server/custom-stock-ui-policy",()=>({getCustomPosStockUiMode:m.mode}));
vi.mock("@/lib/pin-approval",()=>({validateManagerPin:m.pin}));
vi.mock("@/lib/server/rate-limit",()=>({enforceRateLimit:m.rate}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:()=>({rpc:m.rpc,from:m.from})}));
import {POST} from "@/app/api/backoffice/rw-live-branch-stock/route";
import {POST as sessionStock} from "@/app/api/backoffice/rw-live-branch-stock/session/route";
import {POST as archive} from "@/app/api/backoffice/rw-catalog/archive/route";
const tenantId="00000000-0000-4000-8000-000000000001";
const branchId="00000000-0000-4000-8000-000000000011";
const userId="00000000-0000-4000-8000-000000000031";
const productId="00000000-0000-4000-8000-000000000041";
const requestId="00000000-0000-4000-8000-000000000099";
const command={branchId,productId,requestId,kind:"opening_balance",delta:5,openingUnitCost:"12.50",reason:"opening count",evidence:"COUNT-01",pin:"synthetic-pin"};
const request=(patch:Record<string,unknown>={},origin="https://example.invalid")=>new Request("https://example.invalid/api/backoffice/rw-live-branch-stock",{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify({...command,...patch})});
beforeEach(()=>{
 vi.resetAllMocks();
 vi.stubEnv("RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED","false");
 for(const [key,value] of Object.entries({VERCEL_ENV:"production",NEXT_PUBLIC_SUPABASE_URL:"https://deejlitaivfnsbwqdugy.supabase.co",RW_LIVE_READINESS_ENABLED:"true",RW_CATALOG_ENABLED:"true",RW_LIVE_BRANCH_STOCK_ENABLED:"true",RATE_LIMIT_BACKEND:"upstash",UPSTASH_REDIS_REST_URL:"https://mock.invalid",UPSTASH_REDIS_REST_TOKEN:"synthetic"}))vi.stubEnv(key,value);
 m.auth.mockResolvedValue({tenantId,branchId,userId,branchRole:"owner"});
 m.feature.mockResolvedValue(undefined);m.targetFeature.mockResolvedValue(true);m.mode.mockResolvedValue("retail_wholesale");
 m.pin.mockResolvedValue({approved:true,approverUserId:userId,approverRole:"owner"});
 m.rate.mockResolvedValue({ok:true,source:"upstash"});
 const builder={select:m.select,eq:m.eq,maybeSingle:m.maybeSingle};
 m.from.mockReturnValue(builder);m.select.mockReturnValue(builder);m.eq.mockReturnValue(builder);
 m.maybeSingle.mockResolvedValue({data:{stage:"readiness",catalog_enabled:true,branch_stock_adjustment_enabled:true},error:null});
 m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{data:{movement_id:requestId,quantity_after:5},error:null});
});
afterEach(()=>vi.unstubAllEnvs());
describe("RW branch stock route (mocked server dependencies)",()=>{
 it("fails closed if release flag is off or origin is foreign",async()=>{
  vi.stubEnv("RW_LIVE_BRANCH_STOCK_ENABLED","false");
  expect((await POST(request())).status).toBe(503);
  expect((await POST(request({},"https://foreign.invalid"))).status).toBe(403);
  expect(m.auth).not.toHaveBeenCalled();expect(m.rpc).not.toHaveBeenCalled();
 });
 it("rejects other modes and staff roles before any write",async()=>{
  m.mode.mockResolvedValue("optical");
  expect((await POST(request())).status).toBe(403);
  m.auth.mockResolvedValue({tenantId,branchId,userId,branchRole:"staff"});
  expect((await POST(request())).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();expect(m.pin).not.toHaveBeenCalled();
 });
 it("rejects branch scope injection and invalid cost",async()=>{
  expect((await POST(request({branchId:"00000000-0000-4000-8000-000000000012"}))).status).toBe(403);
  expect((await POST(request({openingUnitCost:"12.345"}))).status).toBe(422);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it("rejects missing branch gate or failed live actor verification",async()=>{
  m.maybeSingle.mockResolvedValue({data:null,error:null});
  expect((await POST(request())).status).toBe(503);
  expect(m.pin).not.toHaveBeenCalled();
  m.rpc.mockResolvedValue({error:{message:"FORBIDDEN_PROCUREMENT"}});
  expect((await POST(request())).status).toBe(403);
  expect(m.rpc.mock.calls.every(([name])=>name==="rw_require_live_actor_v1")).toBe(true);
 });
 it("requires distributed rate limiting and verified manager PIN",async()=>{
  m.rate.mockResolvedValue({ok:true,source:"fallback_memory"});
  expect((await POST(request())).status).toBe(503);
  expect(m.pin).not.toHaveBeenCalled();
  m.rate.mockResolvedValue({ok:false,source:"upstash",retryAfterSeconds:60});
  expect((await POST(request())).status).toBe(429);
  m.rate.mockResolvedValue({ok:true,source:"upstash"});
  m.pin.mockResolvedValue({approved:true,approverUserId:userId,approverRole:"it_admin"});
  expect((await POST(request())).status).toBe(403);
  expect(m.rpc.mock.calls.every(([name])=>name==="rw_require_live_actor_v1")).toBe(true);
 });
 it("uses the RW-only atomic database limiter without touching the shared login backend",async()=>{
  vi.stubEnv("RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED","true");
  vi.stubEnv("RATE_LIMIT_BACKEND","memory");
  vi.stubEnv("UPSTASH_REDIS_REST_URL","");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN","");
  m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:name==="rw_branch_stock_pin_limit_v1"?{data:{ok:true,retry_after_seconds:0},error:null}:{data:{movement_id:requestId,quantity_after:5},error:null});
  expect((await POST(request())).status).toBe(200);
  expect(m.rate).not.toHaveBeenCalled();
  expect(m.rpc).toHaveBeenCalledWith("rw_branch_stock_pin_limit_v1",{p_tenant:tenantId,p_branch:branchId,p_actor:userId});
 });
 it("denies exhausted, unavailable and malformed database throttles before verifying PIN",async()=>{
  vi.stubEnv("RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED","true");
  for(const response of [{data:{ok:false,retry_after_seconds:60},error:null},{data:null,error:{message:"unavailable"}},{data:{ok:true,retry_after_seconds:60},error:null},{data:{ok:"true",retry_after_seconds:0},error:null}]){
   m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:response);
   const result=await POST(request());
   expect(result.status).toBe(response.data?.ok===false?429:503);
  }
  expect(m.pin).not.toHaveBeenCalled();expect(m.rate).not.toHaveBeenCalled();
 });
 it("passes only server-derived identity and verified command to the atomic RPC",async()=>{
  const response=await POST(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(m.rpc).toHaveBeenCalledWith("rw_live_branch_stock_adjust_v1",{p_tenant:tenantId,p_branch:branchId,p_actor:userId,p_product:productId,p_request:requestId,p_approver:userId,p_kind:"opening_balance",p_delta:5,p_opening_unit_cost:12.5,p_reason:"opening count",p_evidence:"COUNT-01"});
 });
});

describe("RW catalogue archive route",()=>{
 const req=(patch:Record<string,unknown>={},origin="https://example.invalid")=>new Request("https://example.invalid/api/backoffice/rw-catalog/archive",{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify({branchId,productIds:[productId],requestId,pin:"synthetic-pin",...patch})});
 const enable=()=>{vi.stubEnv("RW_CATALOG_ARCHIVE_ENABLED","true");vi.stubEnv("RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED","true");m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:name==="rw_branch_stock_pin_limit_v1"?{data:{ok:true,retry_after_seconds:0},error:null}:{data:{archived_count:1},error:null});};
 it("requires opt-in, same origin, current branch, and CUSTOM RW role",async()=>{
  vi.stubEnv("RW_CATALOG_ARCHIVE_ENABLED","false");
  expect((await archive(req())).status).toBe(503);
  enable();
  expect((await archive(req({},"https://foreign.invalid"))).status).toBe(403);
  expect((await archive(req({branchId:"00000000-0000-4000-8000-000000000012"}))).status).toBe(403);
  m.mode.mockResolvedValue("optical");
  expect((await archive(req())).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it("passes server-derived actor and verified approver only after branch gate and distributed PIN checks",async()=>{
  enable();
  expect((await archive(req())).status).toBe(200);
  expect(m.rpc).toHaveBeenCalledWith("rw_catalog_archive_v1",{p_tenant:tenantId,p_branch:branchId,p_actor:userId,p_products:[productId],p_request:requestId,p_approver:userId});
  expect(m.rate).not.toHaveBeenCalled();
 });
 it("rejects absent release or invalid PIN without archive RPC",async()=>{
  enable();m.maybeSingle.mockResolvedValue({data:null,error:null});
  expect((await archive(req())).status).toBe(503);
  m.maybeSingle.mockResolvedValue({data:{stage:"readiness",catalog_enabled:true,branch_stock_adjustment_enabled:true},error:null});
  m.pin.mockResolvedValue({approved:false});
  expect((await archive(req())).status).toBe(403);
  expect(m.rpc.mock.calls.some(([name])=>name==="rw_catalog_archive_v1")).toBe(false);
 });
});

describe("RW session-authorized stock count",()=>{
 const {branchId:b,productId:p,requestId:r,kind,delta,openingUnitCost}=command;
 const cmd={branchId:b,productId:p,requestId:r,kind,delta,openingUnitCost};
 const req=(patch:Record<string,unknown>={},origin="https://example.invalid")=>new Request("https://example.invalid/api/backoffice/rw-live-branch-stock/session",{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify({...cmd,...patch})});
 it("uses the signed-in actor, records explicit session authorization and never verifies a PIN",async()=>{
  expect((await sessionStock(req())).status).toBe(200);
  expect(m.rpc).toHaveBeenCalledWith("rw_live_branch_stock_adjust_v1",{p_tenant:tenantId,p_branch:branchId,p_actor:userId,p_product:productId,p_request:requestId,p_approver:userId,p_kind:"opening_balance",p_delta:5,p_opening_unit_cost:12.5,p_reason:"SESSION_AUTHORIZED_OPENING_BALANCE",p_evidence:"system-request:"+requestId});
  expect(m.pin).not.toHaveBeenCalled();expect(m.rate).not.toHaveBeenCalled();
 });
 it("permits only Suphalak manager delegated target, retaining target stock gates and excluding PIN/archive lanes",async()=>{
  const tenant="5abc8248-7218-43fa-8e93-a3c64b74b81e",target="00000000-0000-4000-8000-000000000012";
  m.auth.mockResolvedValue({tenantId:tenant,branchId,userId,branchRole:"manager"});
  m.rpc.mockImplementation(async(name:string)=>name==="rw_catalog_delegate_branches_v1"?{data:[branchId,target],error:null}:name==="rw_catalog_actor_v1"?{data:"manager",error:null}:{data:{movement_id:requestId,quantity_after:5},error:null});
  expect((await sessionStock(req({branchId:target}))).status).toBe(200);
  expect(m.rpc).toHaveBeenCalledWith("rw_live_branch_stock_adjust_v1",expect.objectContaining({p_tenant:tenant,p_branch:target,p_actor:userId,p_approver:userId}));
  expect(m.eq).toHaveBeenCalledWith("branch_id",target);
  expect(m.targetFeature).toHaveBeenCalledWith(tenant,target,"stock_management");
  m.rpc.mockClear();
  m.targetFeature.mockResolvedValueOnce(false);
  expect((await sessionStock(req({branchId:target}))).status).toBe(403);
  expect(m.rpc.mock.calls.some(([name])=>name==="rw_live_branch_stock_adjust_v1")).toBe(false);
  m.targetFeature.mockRejectedValueOnce(new Error("feature lookup unavailable"));
  expect((await sessionStock(req({branchId:target}))).status).toBe(403);
  expect(m.rpc.mock.calls.some(([name])=>name==="rw_live_branch_stock_adjust_v1")).toBe(false);
  m.maybeSingle.mockResolvedValue({data:{stage:"readiness",catalog_enabled:true,branch_stock_adjustment_enabled:false},error:null});
  expect((await sessionStock(req({branchId:target}))).status).toBe(503);
  expect(m.rpc.mock.calls.some(([name])=>name==="rw_live_branch_stock_adjust_v1")).toBe(false);
  expect((await POST(request({branchId:target}))).status).toBe(403);
  expect(m.pin).not.toHaveBeenCalled();
 });
 it("rejects forged approval, PIN or external evidence and cross-branch request",async()=>{
  for(const patch of [{approverId:userId},{actorId:userId},{pin:"1234"},{reason:"manual"},{evidence:"fake"},{delta:0},{openingUnitCost:"12.345"}])expect((await sessionStock(req(patch))).status).toBe(422);
  expect((await sessionStock(req({branchId:"00000000-0000-4000-8000-000000000012"}))).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it("denies foreign origins, other modes and unapproved roles before any write",async()=>{
  expect((await sessionStock(req({},"https://foreign.invalid"))).status).toBe(403);
  m.mode.mockResolvedValue("optical");expect((await sessionStock(req())).status).toBe(403);
  m.mode.mockResolvedValue("retail_wholesale");
  for(const branchRole of ["staff","accountant","auditor"]){m.auth.mockResolvedValue({tenantId,branchId,userId,branchRole});expect((await sessionStock(req())).status).toBe(403);}
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it("fails closed when branch release or actual live actor eligibility is missing",async()=>{
  m.maybeSingle.mockResolvedValue({data:null,error:null});
  expect((await sessionStock(req())).status).toBe(503);
  m.rpc.mockResolvedValue({error:{message:"FORBIDDEN_PROCUREMENT"}});
  expect((await sessionStock(req())).status).toBe(403);
  expect(m.rpc.mock.calls.every(([name])=>name==="rw_require_live_actor_v1")).toBe(true);
 });
});
