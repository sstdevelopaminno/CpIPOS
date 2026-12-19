import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({guard:vi.fn(),from:vi.fn(),select:vi.fn(),eq:vi.fn(),is:vi.fn(),ilike:vi.fn(),order:vi.fn(),range:vi.fn(),limit:vi.fn(),abortSignal:vi.fn(),media:vi.fn()}));
vi.mock("@/lib/server/mobile-counter-pilot-guard",()=>({requireMobileCounterPilot:m.guard}));
vi.mock("@/lib/pos-session-guard",()=>({PosGuardError:class extends Error{code="denied";status=403;}}));
vi.mock("@/lib/feature-gate",()=>({FeatureGateError:class extends Error{code="denied";status=403;}}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:()=>({from:m.from})}));
vi.mock("@/lib/product-media",()=>({loadProductMediaMap:m.media}));
import {GET} from "@/app/api/mobile-counter/products/route";
const origin="https://mobile.example.invalid",tenant="tenant-test",branch="branch-test";
const row={id:"00000000-0000-4000-8000-000000000001",sku:"0012345",name:"Test",category:"Test",sell_unit:"ลัง",price:930,metadata:{rw_wholesale_price:920},updated_at:"2026-12-17T08:00:00Z"};
const request=(query="",host=origin)=>new Request(host+"/api/mobile-counter/products"+query);
beforeEach(()=>{
 vi.resetAllMocks();
 vi.stubEnv("MOBILE_COUNTER_ONLY_DEPLOYMENT","true");vi.stubEnv("MOBILE_COUNTER_LOGIN_ORIGIN",origin);vi.stubEnv("MOBILE_COUNTER_RW_QUOTE_ENABLED","true");
 m.guard.mockResolvedValue({scope:{session:{tenant_id:tenant,branch_id:branch}}});
 for(const method of ["from","select","eq","is","ilike","order","range","limit"] as const)m[method].mockReturnValue(m);
 m.abortSignal.mockResolvedValue({data:[row],error:null});m.media.mockResolvedValue(new Map());
});
afterEach(()=>vi.unstubAllEnvs());
describe("mobile catalog isolated route",()=>{
 it("scans exact barcode on full branch, not just first page",async()=>{
  const res=await GET(request("?barcode=0012345"));
  expect(res.status).toBe(200);expect(m.from).toHaveBeenCalledWith("products");expect(m.select).toHaveBeenCalledWith("id,sku,name,category,price,metadata,updated_at,sell_unit");
  expect(m.eq.mock.calls).toEqual([["tenant_id",tenant],["branch_id",branch],["is_active",true],["sku","0012345"]]);
  expect(m.is).toHaveBeenCalledWith("deleted_at",null);
  expect(m.limit).toHaveBeenCalledWith(2);expect(m.range).not.toHaveBeenCalled();
  const result=await res.json();expect(result.data.products[0]).toMatchObject({sku:"0012345",wholesale_ready:true,revision:row.updated_at,sell_unit:"ลัง",retail_unit_price_minor:93000,wholesale_unit_price_minor:92000,wholesale_applied:true,units:["piece"]});
  expect(result.data.products[0]).not.toHaveProperty("metadata");
  expect(result.data.checkout_enabled).toBe(false);
 });
 it("requests page beyond default 1000 cap with tenant/branch scope",async()=>{
  const res=await GET(request("?offset=1260&q=Test"));
  expect(res.status).toBe(200);expect(m.range).toHaveBeenCalledWith(1260,1320);expect(m.ilike).toHaveBeenCalledWith("name","%Test%");
  expect(m.order.mock.calls).toEqual([["category"],["name"],["id"]]);
  expect(m.eq.mock.calls).toEqual([["tenant_id",tenant],["branch_id",branch],["is_active",true]]);
 });
 it("does not expose duplicate barcode matches or accept foreign scope",async()=>{
  m.abortSignal.mockResolvedValue({data:[row,{...row,id:"00000000-0000-4000-8000-000000000002"}],error:null});
  expect((await GET(request("?barcode=0012345"))).status).toBe(409);
  expect(m.media).not.toHaveBeenCalled();
  m.from.mockClear();
  expect((await GET(request("?tenant_id=other"))).status).toBe(422);
  expect((await GET(request("","https://other.invalid"))).status).toBe(403);
  expect(m.from).not.toHaveBeenCalled();
 });
});
