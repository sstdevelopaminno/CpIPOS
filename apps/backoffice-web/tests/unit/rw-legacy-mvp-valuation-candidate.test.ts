import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn(), eq: vi.fn(), in: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseServiceClient: () => ({ from:m.from }) }));
import { resolveOrderPricing } from "@/lib/services/pos-sales-mvp-service";

const input = { tenantId:"tenant", branchId:"branch", items:[{product_id:"p",quantity:2}] };
const row = {id:"p",name:"Product",price:10,is_active:true};
describe("RW legacy order server valuation guard (candidate)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.from.mockReturnValue({select:m.select});
    m.select.mockReturnValue({eq:m.eq});
    m.eq.mockReturnValue({eq:m.eq,in:m.in});
  });
  it("rejects pending cost regardless of stale client cart or request protocol", async () => {
    m.in.mockResolvedValue({data:[{...row,metadata:{rw_opening_valuation_status:"pending_cost"}}],error:null});
    expect(await resolveOrderPricing(input)).toMatchObject({ok:false,status:409,code:"RW_OPENING_VALUATION_INCOMPLETE"});
    expect(m.eq).toHaveBeenCalledWith("tenant_id","tenant");
    expect(m.eq).toHaveBeenCalledWith("branch_id","branch");
    expect(m.in).toHaveBeenCalledWith("id",["p"]);
    expect(m.select).toHaveBeenCalledWith("id,name,price,is_active,metadata");
  });
  it("rejects the entire mixed cart when any product is pending", async () => {
    m.in.mockResolvedValue({data:[row,{...row,id:"q",metadata:{rw_opening_valuation_status:"pending_cost"}}],error:null});
    expect(await resolveOrderPricing({...input,items:[...input.items,{product_id:"q",quantity:1}]})).toMatchObject({ok:false,status:409});
  });
  it("preserves established pricing for ordinary products", async () => {
    m.in.mockResolvedValue({data:[{...row,metadata:null}],error:null});
    expect(await resolveOrderPricing(input)).toMatchObject({ok:true,totals:{grand_total:20}});
  });
  it("does not price an ID absent from the authenticated branch", async () => {
    m.in.mockResolvedValue({data:[],error:null});
    expect(await resolveOrderPricing(input)).toMatchObject({ok:false,code:"product_unavailable"});
  });
  it("fails before pricing when the authoritative query fails", async () => {
    m.in.mockResolvedValue({data:null,error:{message:"unavailable"}});
    expect(await resolveOrderPricing(input)).toMatchObject({ok:false,status:500});
  });
});
