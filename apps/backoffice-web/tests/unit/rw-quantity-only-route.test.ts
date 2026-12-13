import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({auth:vi.fn(),feature:vi.fn(),mode:vi.fn(),rpc:vi.fn(),from:vi.fn(),select:vi.fn(),eq:vi.fn(),is:vi.fn(),maybeSingle:vi.fn()}));
vi.mock("@/lib/pos-api-auth",()=>({getPosApiAuthContext:m.auth}));
vi.mock("@/lib/pos-session-guard",()=>({PosGuardError:class extends Error{code="forbidden";status=403;}}));
vi.mock("@/lib/pos-api-feature-guard",()=>({requirePosApiFeature:m.feature,featureGateFail:()=>null}));
vi.mock("@/lib/server/custom-stock-ui-policy",()=>({getCustomPosStockUiMode:m.mode}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:()=>({rpc:m.rpc,from:m.from})}));
import {POST} from "@/app/api/backoffice/rw-live-branch-stock/quantity-only/route";
const tenantId="00000000-0000-4000-8000-000000000001",branchId="00000000-0000-4000-8000-000000000011",userId="00000000-0000-4000-8000-000000000031",productId="00000000-0000-4000-8000-000000000041",requestId="00000000-0000-4000-8000-000000000099",movementId="00000000-0000-4000-8000-000000000098";
const expectedUpdatedAt="2026-12-10T01:02:03.123456+00:00",sellUnit="แพ็ค",evidence="fixture:verified-invoice";
const common={branchId,productId,requestId,expectedUpdatedAt,sellUnit,evidence};
const resolve={...common,operation:"resolve",unitCost:"2.50"};
const open={...common,operation:"open",quantity:8};
const valued={product_id:productId,movement_id:movementId,quantity_before:8,quantity_after:8,unit_cost_before:null,unit_cost_after:2.5,value_before:null,value_after:20,valuation_status:"valued",duplicate_request:false};
const pending={...valued,quantity_before:0,unit_cost_after:null,value_after:null,valuation_status:"pending_cost"};
const req=(body:unknown=resolve,origin="https://example.invalid")=>new Request("https://example.invalid/api/backoffice/rw-live-branch-stock/quantity-only",{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify(body)});
const writes=()=>m.rpc.mock.calls.filter(([name])=>name!=="rw_require_live_actor_v1");
beforeEach(()=>{
 vi.resetAllMocks();
 for(const [key,value] of Object.entries({VERCEL_ENV:"production",NEXT_PUBLIC_SUPABASE_URL:"https://deejlitaivfnsbwqdugy.supabase.co",RW_LIVE_READINESS_ENABLED:"true",RW_CATALOG_ENABLED:"true",RW_LIVE_BRANCH_STOCK_ENABLED:"true",RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED:"true",RW_QUANTITY_ONLY_OPENING_ENABLED:"true"}))vi.stubEnv(key,value);
 m.auth.mockResolvedValue({tenantId,branchId,userId,branchRole:"owner"});
 m.mode.mockResolvedValue("retail_wholesale");m.feature.mockResolvedValue(undefined);
 const builder={select:m.select,eq:m.eq,is:m.is,maybeSingle:m.maybeSingle};
 m.from.mockReturnValue(builder);m.select.mockReturnValue(builder);m.eq.mockReturnValue(builder);m.is.mockReturnValue(builder);
 m.maybeSingle.mockResolvedValue({data:{stage:"readiness",catalog_enabled:true,branch_stock_adjustment_enabled:true,quantity_only_opening_enabled:true,quantity_only_cost_resolution_enabled:true,sell_unit:sellUnit,metadata:{catalog_count_source:{unit:sellUnit,counted_quantity:8,sources:[{batch:1,line:1,qty:8}]}}},error:null});
 m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{data:name==="rw_quantity_only_opening_v1"?pending:valued,error:null});
});
afterEach(()=>vi.unstubAllEnvs());
describe("RW quantity-only cost resolution actual handler (mocked server dependencies)",()=>{
 it("binds the real session actor, scope, original revision and verified cost to the RPC",async()=>{
  const r=await POST(req());expect(r.status).toBe(200);expect(r.headers.get("cache-control")).toContain("no-store");expect((await r.json()).data).toEqual(valued);
  expect(writes()).toEqual([["rw_quantity_only_resolve_cost_v1",{p_tenant:tenantId,p_branch:branchId,p_actor:userId,p_product:productId,p_request:requestId,p_expected_updated_at:expectedUpdatedAt,p_evidence:evidence,p_unit_cost:2.5}]]);
 });
 it("rejects foreign origin, injected identity, foreign branch and nonpositive cost",async()=>{
  expect((await POST(req(resolve,"https://foreign.invalid"))).status).toBe(403);
  for(const patch of [{actorId:userId},{tenantId},{unitCost:"0"},{unitCost:"1.001"}])expect((await POST(req({...resolve,...patch}))).status).toBe(422);
  expect((await POST(req({...resolve,branchId:"00000000-0000-4000-8000-000000000012"}))).status).toBe(403);expect(writes()).toHaveLength(0);
 });
 it("denies staff, other modes and disabled gate before mutation",async()=>{
  m.auth.mockResolvedValue({tenantId,branchId,userId,branchRole:"staff"});expect((await POST(req())).status).toBe(403);
  m.auth.mockResolvedValue({tenantId,branchId,userId,branchRole:"manager"});m.mode.mockResolvedValue("optical");expect((await POST(req())).status).toBe(403);
  m.mode.mockResolvedValue("retail_wholesale");vi.stubEnv("RW_QUANTITY_ONLY_OPENING_ENABLED","false");expect((await POST(req())).status).toBe(503);expect(writes()).toHaveLength(0);
 });
 it("allows quantity-only opening while the separate cost gate is off",async()=>{
  m.maybeSingle.mockResolvedValue({data:{stage:"readiness",catalog_enabled:true,branch_stock_adjustment_enabled:true,quantity_only_opening_enabled:true,quantity_only_cost_resolution_enabled:false,sell_unit:sellUnit,metadata:{catalog_count_source:{unit:sellUnit,counted_quantity:8,sources:[{batch:1,line:1,qty:8}]}}},error:null});
  expect((await POST(req(resolve))).status).toBe(503);expect(writes()).toHaveLength(0);
  expect((await POST(req(open))).status).toBe(200);expect(writes().map(([name])=>name)).toEqual(["rw_quantity_only_opening_v1"]);
 });
 it("returns conflict for stale version and incomplete valuation without inventing success",async()=>{
  for(const message of ["RW_STOCK_PRODUCT_CONFLICT","RW_STOCK_VALUATION_REVIEW","RW_OPENING_NOT_PENDING"]){
   m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{error:{message}});
   expect((await POST(req())).status).toBe(409);
  }
 });
 it("fails closed for missing or contradictory successful RPC payloads",async()=>{
  for(const data of [null,{}, {...valued,valuation_status:"pending_cost"},{...valued,quantity_after:9},{...valued,unit_cost_after:0},{...valued,value_after:null},{...valued,value_after:19.99},{...valued,value_after:20.01},{...valued,value_before:0},{...valued,unit_cost_before:0},{...valued,product_id:branchId},{...valued,duplicate_request:"false"}]){
   m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{data,error:null});
   expect((await POST(req())).status).toBe(503);
  }
 });
 it("checks fractional minor units and refuses unsafe totals",async()=>{
  const fractional={...valued,quantity_before:3,quantity_after:3,unit_cost_after:0.1,value_after:0.3};
  m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{data:fractional,error:null});
  expect((await POST(req({...resolve,unitCost:"0.10"}))).status).toBe(200);
  const unsafe={...valued,quantity_before:999999999,quantity_after:999999999,unit_cost_after:9999999999.99,value_after:999999999*9999999999.99};
  m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{data:unsafe,error:null});
  expect((await POST(req({...resolve,unitCost:"9999999999.99"}))).status).toBe(503);
 });
 it("checks every bulk opening result against the original count and identity",async()=>{
  const secondId="00000000-0000-4000-8000-000000000042",secondRequest="00000000-0000-4000-8000-000000000097";
  const first={productId,requestId,expectedUpdatedAt,sellUnit,evidence};
  const bulk={operation:"bulk_open",branchId,rows:[{...first,quantity:8},{...first,productId:secondId,requestId:secondRequest,quantity:9}]};
  const second={...pending,product_id:secondId,movement_id:secondRequest,quantity_after:9};
  for(const data of [null,{row_count:1,results:[pending]},{row_count:2,results:[pending,pending]},{row_count:2,results:[pending,{...second,quantity_after:8}]},{row_count:2,results:[pending,{...second,value_after:0}]}]){
   m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{data,error:null});
   expect((await POST(req(bulk))).status).toBe(503);
  }
  m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{data:{row_count:2,results:[second,pending]},error:null});
  expect((await POST(req(bulk))).status).toBe(200);
 });
 it("accepts an exact idempotent cost replay and keeps the original request ID",async()=>{
  m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{data:{...valued,duplicate_request:true},error:null});
  expect((await POST(req())).status).toBe(200);expect((await POST(req())).status).toBe(200);
  expect(writes().map(([,args])=>args.p_request)).toEqual([requestId,requestId]);
 });
 it("accepts only pending-cost opening results with null valuation",async()=>{
  expect((await POST(req(open))).status).toBe(200);
  m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{data:{...pending,unit_cost_after:0,value_after:0},error:null});
  expect((await POST(req(open))).status).toBe(503);
 });
});
