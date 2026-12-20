import { beforeEach, expect, it, vi } from "vitest";
const scope=vi.hoisted(()=>({session:{
  id:"session-test",tenant_id:"5abc8248-7218-43fa-8e93-a3c64b74b81e",branch_id:"deb0edfd-28eb-4e4f-ac2b-b31521818f71",
  user_id:"actor-test",shift_id:"shift-test"
}}));
const mocks=vi.hoisted(()=>({from:vi.fn(),requirePermission:vi.fn(),requireTenantFeature:vi.fn()}));
vi.mock("@/lib/pos-session-guard",()=>({requirePosSession:async()=>scope,requirePermission:mocks.requirePermission,PosGuardError:class extends Error{}}));
vi.mock("@/lib/feature-gate",()=>({requireTenantFeature:mocks.requireTenantFeature,FeatureGateError:class extends Error{}}));
vi.mock("@/lib/supabase-admin",()=>({getSupabaseServiceClient:()=>({from:mocks.from})}));
import {GET} from "@/app/api/pos/sales/wholesale-bill/route";
const orderId="00000000-0000-0000-0000-0000000000aa";
const req=()=>new Request("https://example.test/api/pos/sales/wholesale-bill?order_id="+orderId);
const filters: Array<[string,string,unknown]>=[];
let orderStatus:string;
beforeEach(()=>{
  vi.clearAllMocks(); filters.length=0;orderStatus="queued";
  scope.session.branch_id="deb0edfd-28eb-4e4f-ac2b-b31521818f71";scope.session.shift_id="shift-test";
  mocks.from.mockImplementation((table:string)=>{
    const result=table==="shifts"?{data:{id:"shift-test"},error:null}:table==="orders"?{data:{id:orderId,order_no:"TEST-01",status:orderStatus,paid_total:0,total_amount:181,discount_amount:0,tax_total:0,created_at:"2026-12-20T00:00:00Z",metadata:{tax_lines:[]}},error:null}:
      {data:[{id:"line-r",product_id:"p",name:"ทดสอบ",quantity:1,unit_price:65,notes:null},{id:"line-w",product_id:"p",name:"ทดสอบ",quantity:2,unit_price:58,notes:"ขายส่ง"}],error:null};
    const chain={select:vi.fn(),eq:vi.fn(),like:vi.fn(),gt:vi.fn(),limit:vi.fn(),maybeSingle:vi.fn()};
    chain.select.mockReturnValue(chain);chain.eq.mockImplementation((k,v)=>{filters.push([table,k,v]);return chain;});
    chain.like.mockImplementation((k,v)=>{filters.push([table,k,v]);return chain;});
    chain.gt.mockReturnValue(chain);chain.limit.mockResolvedValue(result);chain.maybeSingle.mockResolvedValue(result);
    return chain;
  });
});
it("reopens the committed mixed bill using authoritative stored amounts without writing or resubmitting",async()=>{
  const res=await GET(req()); expect(res.status).toBe(200);
  const body=await res.json();
  expect(body.data.total_amount).toBe(181);
  expect(body.data.items.map((x:{price:number})=>x.price)).toEqual([65,58]);
  expect(body.data.items[1].rw_price_mode).toBe("wholesale");
  expect(mocks.requirePermission).toHaveBeenCalledWith(scope,"sale:create");
  for(const [table,key,value] of [["orders","created_by","actor-test"],["orders","shift_id","shift-test"],["orders","request_id","pos-sale-rw-%"],["orders","branch_id",scope.session.branch_id],["order_items","branch_id",scope.session.branch_id]]) expect(filters).toContainEqual([table,key,value]);
});
it("rejects another branch before DB access",async()=>{
  scope.session.branch_id="00000000-0000-0000-0000-000000000001";
  expect((await GET(req())).status).toBe(403);expect(mocks.from).not.toHaveBeenCalled();
});
it("rejects an already completed bill rather than replaying payment",async()=>{
  orderStatus="completed";expect((await GET(req())).status).toBe(409);expect(mocks.from).not.toHaveBeenCalledWith("order_items");
});
it("rejects a session without an open shift",async()=>{
  scope.session.shift_id="";
  expect((await GET(req())).status).toBe(409);expect(mocks.from).not.toHaveBeenCalled();
});
it("recovers an unknown POST outcome by its original scoped idempotency key",async()=>{
  const requestId="pos-sale-rw-00000000-0000-0000-0000-0000000000bb";
  const res=await GET(new Request("https://example.test/api/pos/sales/wholesale-bill?request_id="+requestId));
  expect(res.status).toBe(200);expect(filters).toContainEqual(["orders","request_id",requestId]);
  expect(filters).toContainEqual(["order_items","order_id",orderId]);
});
