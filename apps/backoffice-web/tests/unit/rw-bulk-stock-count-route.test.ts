import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({auth:vi.fn(),feature:vi.fn(),mode:vi.fn(),rpc:vi.fn(),from:vi.fn()}));
vi.mock("@/lib/pos-api-auth",()=>({getPosApiAuthContext:m.auth}));
vi.mock("@/lib/pos-session-guard",()=>({PosGuardError:class extends Error{code="forbidden";status=403;}}));
vi.mock("@/lib/pos-api-feature-guard",()=>({requirePosApiFeature:m.feature,featureGateFail:()=>null}));
vi.mock("@/lib/server/custom-stock-ui-policy",()=>({getCustomPosStockUiMode:m.mode}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:()=>({rpc:m.rpc,from:m.from})}));
import {GET,POST} from "@/app/api/backoffice/rw-bulk-stock-count/route";
import {bulkStockCatalogHash,bulkStockConfig,bulkStockRequestId,bulkStockReason,bulkStockEvidence} from "@/lib/retail-wholesale/bulk-stock-count";
const tenantId="00000000-0000-4000-8000-000000000001",branchId="00000000-0000-4000-8000-000000000011";
const userId="00000000-0000-4000-8000-000000000031",p1="00000000-0000-4000-8000-000000000041",p2="00000000-0000-4000-8000-000000000042";
const i1="00000000-0000-4000-8000-000000000051",i2="00000000-0000-4000-8000-000000000052",runId="00000000-0000-4000-8000-000000000061";
const env={VERCEL_ENV:"production",NEXT_PUBLIC_SUPABASE_URL:"https://deejlitaivfnsbwqdugy.supabase.co",RW_LIVE_READINESS_ENABLED:"true",
 RW_CATALOG_ENABLED:"true",RW_LIVE_BRANCH_STOCK_ENABLED:"true",RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED:"true",RATE_LIMIT_BACKEND:"memory",
 RW_BULK_STOCK_ENABLED:"true",RW_BULK_STOCK_TENANT_ID:tenantId,RW_BULK_STOCK_BRANCH_ID:branchId,RW_BULK_STOCK_RUN_ID:runId,
 RW_BULK_STOCK_CATALOG_HASH:bulkStockCatalogHash([p1,p2]),RW_BULK_STOCK_EXPECTED_COUNT:"2",RW_BULK_STOCK_PLAN_SECRET:"synthetic-test-secret-of-sufficient-length"};
const config=bulkStockConfig(env)!;
let data:Record<string,unknown[]>;
const request=(body:unknown,origin="https://example.invalid")=>new Request("https://example.invalid/api/backoffice/rw-bulk-stock-count",{
 method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify(body)});
const writes=()=>m.rpc.mock.calls.filter(([name])=>name==="rw_live_branch_stock_adjust_v1");
async function preview(){const r=await GET();expect(r.status).toBe(200);return (await r.json()).data;}
beforeEach(()=>{
 vi.resetAllMocks();for(const [key,value] of Object.entries(env))vi.stubEnv(key,value);
 m.auth.mockResolvedValue({tenantId,branchId,userId,branchRole:"owner"});m.mode.mockResolvedValue("retail_wholesale");m.feature.mockResolvedValue(undefined);
 data={
  products:[{id:p1,sku:"1",name:"A",stock_deduction_mode:"recipe_deduction"},{id:p2,sku:"2",name:"B",stock_deduction_mode:"recipe_deduction"}],
  recipes:[{product_id:p1,ingredient_id:i1,quantity_per_item:1,applies_when_takeaway_only:false},{product_id:p2,ingredient_id:i2,quantity_per_item:1,applies_when_takeaway_only:false}],
  ingredients:[{id:i1,name:"STOCK:A",base_unit:"piece",quantity_on_hand:1,avg_unit_cost:10},{id:i2,name:"STOCK:B",base_unit:"piece",quantity_on_hand:2,avg_unit_cost:20}],
  rw_warehouse_commands:[]
 };
 m.from.mockImplementation((table:string)=>{
  const builder={select:vi.fn(),eq:vi.fn(),is:vi.fn(),in:vi.fn(),order:vi.fn(),range:vi.fn(),limit:vi.fn(),maybeSingle:vi.fn()};
  for(const method of [builder.select,builder.eq,builder.is,builder.in,builder.order])method.mockReturnValue(builder);
  builder.range.mockImplementation(async(start:number,end:number)=>({data:(data[table]??[]).slice(start,end+1),error:null}));
  builder.limit.mockImplementation(async(limit:number)=>({data:(data[table==="rw_warehouse_commands"?"opening_history":table]??[]).slice(0,limit),error:null}));
  builder.maybeSingle.mockResolvedValue({data:{stage:"readiness",catalog_enabled:true,branch_stock_adjustment_enabled:true},error:null});return builder;
 });
 m.rpc.mockImplementation(async(name:string,p:Record<string,unknown>)=>name==="rw_require_live_actor_v1"?{error:null}:
  {data:{product_id:p.p_product,movement_id:"movement"},error:null});
});
afterEach(()=>vi.unstubAllEnvs());
describe("bulk count route",()=>{
 it("fails closed for disabled mode, foreign origin, staff or different branch",async()=>{
  vi.stubEnv("RW_BULK_STOCK_ENABLED","false");expect((await GET()).status).toBe(503);
  vi.stubEnv("RW_BULK_STOCK_ENABLED","true");
  expect((await POST(request({},"https://foreign.invalid"))).status).toBe(403);
  m.auth.mockResolvedValue({tenantId,branchId,userId,branchRole:"staff"});expect((await GET()).status).toBe(403);
  m.auth.mockResolvedValue({tenantId,branchId:i1,userId,branchRole:"owner"});expect((await GET()).status).toBe(403);
  expect(writes()).toHaveLength(0);
 });
 it("does not sign any write proof when one active SKU has a zero cost",async()=>{
  data.ingredients=[data.ingredients[0],{id:i2,name:"STOCK:B",base_unit:"piece",quantity_on_hand:2,avg_unit_cost:0}];
  const plan=await preview();expect(plan.blocked).toHaveLength(1);expect(plan.rows).toEqual([]);expect(writes()).toHaveLength(0);
  data.products=data.products.slice(0,1);expect((await GET()).status).toBe(409);
 });
 it("sends the fixed +100, session actor, and durable per-run request ID to canonical RPC",async()=>{
  const plan=await preview();expect(plan.rows).toHaveLength(2);
  const body={confirmed:true,expires:plan.expires,rows:plan.rows};
  const response=await POST(request(body));expect(response.status).toBe(200);expect((await response.json()).data.completed).toEqual([p1,p2]);
  expect(writes()[0][1]).toEqual({p_tenant:tenantId,p_branch:branchId,p_actor:userId,p_product:p1,p_request:bulkStockRequestId(config,p1),
    p_approver:userId,p_kind:"count_adjustment",p_delta:100,p_opening_unit_cost:null,p_reason:bulkStockReason(config),p_evidence:bulkStockEvidence(config,p1)});
  expect((await POST(request({...body,confirmed:false}))).status).toBe(422);
  expect((await POST(request({...body,rows:[{...plan.rows[0],id:i1}]}))).status).toBe(409);
  expect(writes()).toHaveLength(2);
 });
 it("uses provisional 15 only on the pinned zero-stock SKU and records the distinct audit reason",async()=>{
  vi.stubEnv("RW_BULK_STOCK_OPENING_COST","15");vi.stubEnv("RW_BULK_STOCK_OPENING_HASH",bulkStockCatalogHash([p2]));vi.stubEnv("RW_BULK_STOCK_OPENING_COUNT","1");
  data.ingredients=[data.ingredients[0],{id:i2,name:"STOCK:B",base_unit:"piece",quantity_on_hand:0,avg_unit_cost:0}];
  const plan=await preview();expect(plan.openingPending).toBe(1);expect(plan.pendingValue).toBe(2500);
  expect(plan.rows.map((row:{kind:string})=>row.kind)).toEqual(["count_adjustment","opening_balance"]);
  const response=await POST(request({confirmed:true,expires:plan.expires,rows:plan.rows}));
  expect((await response.json()).data.completed).toEqual([p1,p2]);
  expect(writes()[0][1]).toMatchObject({p_kind:"count_adjustment",p_opening_unit_cost:null});
  expect(writes()[1][1]).toMatchObject({p_kind:"opening_balance",p_delta:100,p_opening_unit_cost:15,
    p_request:bulkStockRequestId(config,p2),p_reason:bulkStockReason(config,"opening_balance"),p_evidence:bulkStockEvidence(config,p2,"opening_balance")});
  expect((await POST(request({confirmed:true,expires:plan.expires,rows:[{...plan.rows[0],kind:"opening_balance"}]}))).status).toBe(409);
  expect(writes()).toHaveLength(2);
  data.rw_warehouse_commands=[{request_id:bulkStockRequestId(config,p2),payload:{product:p2,operation:"branch_stock_adjustment",kind:"opening_balance",
   delta:100,opening_unit_cost:15,branch:branchId,reason:bulkStockReason(config,"opening_balance"),evidence:bulkStockEvidence(config,p2,"opening_balance")},result:{product_id:p2,movement_id:"movement"}}];
  data.ingredients=[data.ingredients[0],{id:i2,name:"STOCK:B",base_unit:"piece",quantity_on_hand:100,avg_unit_cost:15}];
  const next=await preview();expect(next.openingCommitted).toBe(1);expect(next.rows.map((row:{id:string})=>row.id)).toEqual([p1]);
 });
 it("rejects a changed pinned set or any earlier opening movement",async()=>{
  vi.stubEnv("RW_BULK_STOCK_OPENING_COST","15");vi.stubEnv("RW_BULK_STOCK_OPENING_HASH",bulkStockCatalogHash([p2]));vi.stubEnv("RW_BULK_STOCK_OPENING_COUNT","1");
  expect((await GET()).status).toBe(409);
  data.ingredients=[data.ingredients[0],{id:i2,name:"STOCK:B",base_unit:"piece",quantity_on_hand:0,avg_unit_cost:0}];
  data.stock_movements=[{ingredient_id:i2}];expect((await GET()).status).toBe(409);expect(writes()).toHaveLength(0);
 });
 it("stops immediately on uncertain RPC result; next preview uses retained command ledger",async()=>{
  const plan=await preview();
  m.rpc.mockImplementation(async(name:string)=>name==="rw_require_live_actor_v1"?{error:null}:{error:{message:"uncertain"}});
  const response=await POST(request({confirmed:true,expires:plan.expires,rows:plan.rows}));
  expect((await response.json()).data).toEqual({completed:[],stopped:"RW_BULK_RECONCILE"});expect(writes()).toHaveLength(1);
  data.rw_warehouse_commands=[{request_id:bulkStockRequestId(config,p1),payload:{product:p1,operation:"branch_stock_adjustment",kind:"count_adjustment",delta:100,
   branch:branchId,reason:bulkStockReason(config),evidence:bulkStockEvidence(config,p1)},result:{product_id:p1,movement_id:"movement"}}];
  const next=await preview();expect(next.committed).toBe(1);expect(next.rows.map((r:{id:string})=>r.id)).toEqual([p2]);
 });
});
