import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const st = vi.hoisted(() => ({
  role:"owner", tenant:"tenant-a", branch:"branch-a", sessionTenant:"tenant-a", sessionBranch:"branch-a",
  row:{id:"00000000-0000-4000-8000-000000000001",tax_id:"0125561003169",entity_type:"company",is_active:true} as Record<string,unknown>|null,
  error:null as {code:string}|null, calls:[] as Array<unknown[]>, audit:vi.fn(), lookup:vi.fn(), rateLimit:vi.fn(), archivedRows:[] as Array<Record<string,unknown>>, archivedCount:0
}));
vi.mock("@/lib/pos-api-auth",()=>({getPosApiAuthContext:async()=>({tenantId:st.tenant,branchId:st.branch,userId:"actor-a",branchRole:st.role,platformRole:"staff"})}));
vi.mock("@/lib/pos-session-guard",()=>({requirePosSession:async()=>({session:{tenant_id:st.sessionTenant,branch_id:st.sessionBranch}})}));
vi.mock("@/lib/audit-log",()=>({appendAuditLog:st.audit}));
vi.mock("@/lib/server/rate-limit",()=>({enforceRateLimit:st.rateLimit}));
vi.mock("@/lib/pos-tax-juristic-lookup",()=>({isJuristicLookupId:(x:unknown)=>x==="0125561003169",lookupDbdJuristic:st.lookup}));
vi.mock("@/lib/supabase-admin",()=>({getSupabaseServiceClient:()=>({
  from:(table:string)=>{
    st.calls.push(["from",table]);
    const q={select:(...args:unknown[])=>{st.calls.push(["select",...args]);return q;},
      update:(...args:unknown[])=>{st.calls.push(["update",...args]);return q;},
      eq:(...args:unknown[])=>{st.calls.push(["eq",...args]);return q;},
      order:(...args:unknown[])=>{st.calls.push(["order",...args]);return q;},
      limit:(...args:unknown[])=>{st.calls.push(["limit",...args]);return table==="pos_tax_invoices" ? Promise.resolve({data:[{issued_at:"2026-12-01T00:00:00Z"}],count:1200,error:null}) : q;},
      ilike:(...args:unknown[])=>{st.calls.push(["ilike",...args]);return q;},
      range:(...args:unknown[])=>{st.calls.push(["range",...args]);return Promise.resolve({data:st.archivedRows,count:st.archivedCount,error:st.error});},
      maybeSingle:async()=>({data:st.row,error:st.error})};
    return q;
  }
})}));
import { GET, POST } from "@/app/api/pos/tax-invoices/profiles/route";
const id="00000000-0000-4000-8000-000000000001";
const request=(body:unknown,origin="https://pos.example")=>new Request("https://pos.example/api/pos/tax-invoices/profiles",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
afterEach(()=>{ vi.unstubAllEnvs(); });
beforeEach(()=>{
  vi.stubEnv("POS_TAX_DBD_LOOKUP_ENABLED", undefined);
  Object.assign(st,{role:"owner",tenant:"tenant-a",branch:"branch-a",sessionTenant:"tenant-a",sessionBranch:"branch-a",row:{id,tax_id:"0125561003169",entity_type:"company",is_active:true},error:null,calls:[],archivedRows:[],archivedCount:0});
  st.audit.mockReset().mockResolvedValue({inserted:true});
  st.lookup.mockReset().mockResolvedValue({status:"found"});
  st.rateLimit.mockReset().mockResolvedValue({ok:true,source:"memory",retryAfterSeconds:0});
});
describe("tax registry mutations",()=>{
  it("archives only selected active row in authenticated scope, never deletes invoices",async()=>{
    const response=await POST(request({action:"archive",profile_id:id}));
    expect(response.status).toBe(200);
    expect(st.calls).toContainEqual(["from","pos_tax_invoice_profiles"]);
    expect(st.calls).toContainEqual(["eq","tenant_id","tenant-a"]);
    expect(st.calls).toContainEqual(["eq","branch_id","branch-a"]);
    expect(st.calls).toContainEqual(["eq","id",id]);
    expect(st.calls).toContainEqual(["eq","is_active",true]);
    expect(st.calls).toContainEqual(["update",expect.objectContaining({is_active:false,updated_by:"actor-a"})]);
    expect(st.calls.filter(x=>x[0]==="from")).toHaveLength(1);
    expect(st.audit).toHaveBeenCalledWith(expect.objectContaining({action:"tax_invoice_profile_archived",targetId:id}));
  });
  it("requires owner/manager, matching session, same origin and exact body",async()=>{
    st.role="cashier";
    expect((await POST(request({action:"archive",profile_id:id}))).status).toBe(403);
    st.role="manager";st.sessionBranch="branch-b";
    expect((await POST(request({action:"archive",profile_id:id}))).status).toBe(403);
    st.sessionBranch="branch-a";
    expect((await POST(request({action:"archive",profile_id:id},"https://evil.example"))).status).toBe(403);
    expect((await POST(request({action:"archive",profile_id:id,tenant_id:"tenant-b"}))).status).toBe(422);
    expect(st.calls).toHaveLength(0);expect(st.audit).not.toHaveBeenCalled();
  });
  it("restores the original row only and rejects active duplicate",async()=>{
    st.error={code:"23505"};st.row=null;
    expect((await POST(request({action:"restore",profile_id:id}))).status).toBe(409);
    expect(st.calls).toContainEqual(["eq","is_active",false]);
    expect(st.audit).not.toHaveBeenCalled();
  });
  it("does not claim success for a missing or out-of-scope row",async()=>{
    st.row=null;
    expect((await POST(request({action:"archive",profile_id:id}))).status).toBe(404);
    expect(st.audit).not.toHaveBeenCalled();
  });
  it("reports best-effort audit failure rather than repeating the mutation",async()=>{
    st.audit.mockResolvedValue({inserted:false});
    const res=await POST(request({action:"archive",profile_id:id}));
    expect(res.status).toBe(200);
    expect((await res.json()).data.audit_recorded).toBe(false);
  });
});
describe("juristic lookup",()=>{
  it("returns existing or archived status in local scope with DBD disabled by default",async()=>{
    const body={action:"lookup",tax_id:"0125561003169",entity_type:"company"};
    expect((await (await POST(request(body))).json()).data.status).toBe("existing");
    st.row={...st.row,is_active:false};
    expect((await (await POST(request(body))).json()).data.status).toBe("archived");
    expect(st.lookup).not.toHaveBeenCalled();
    expect(st.rateLimit).not.toHaveBeenCalled();
  });
  it.each([undefined, "", "false", "1", "TRUE", "invalid"])("does not contact DBD or consume quota unless explicitly enabled: %s",async(value)=>{
    vi.stubEnv("POS_TAX_DBD_LOOKUP_ENABLED", value);
    st.row=null;
    const body={action:"lookup",tax_id:"0125561003169",entity_type:"company"};
    const res=await POST(request(body));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect((await res.json()).data).toEqual({status:"disabled"});
    expect(st.lookup).not.toHaveBeenCalled();
    expect(st.rateLimit).not.toHaveBeenCalled();
    expect(st.calls).toContainEqual(["eq","tenant_id","tenant-a"]);
    expect(st.calls).toContainEqual(["eq","branch_id","branch-a"]);
    expect((await POST(request({...body,dbd_enabled:true}))).status).toBe(422);
    expect(st.lookup).not.toHaveBeenCalled();
  });
  it("calls DBD only when explicitly enabled and scoped registry has no matching ID; denies individual lookup",async()=>{
    vi.stubEnv("POS_TAX_DBD_LOOKUP_ENABLED", "true");
    st.row=null;
    const body={action:"lookup",tax_id:"0125561003169",entity_type:"company"};
    expect((await POST(request({...body,entity_type:"individual"}))).status).toBe(422);
    expect(st.lookup).not.toHaveBeenCalled();
    expect((await (await POST(request(body))).json()).data.status).toBe("found");
    expect(st.lookup).toHaveBeenCalledWith("0125561003169");
    expect(st.rateLimit).toHaveBeenNthCalledWith(1,{namespace:"tax-dbd-actor",key:JSON.stringify(["tenant-a","actor-a"]),max:20,windowMs:60000,failClosedOnBackendError:true});
    expect(st.rateLimit).toHaveBeenNthCalledWith(2,{namespace:"tax-dbd-tenant",key:"tenant-a",max:120,windowMs:60000,failClosedOnBackendError:true});
    expect(st.calls).toContainEqual(["eq","tenant_id","tenant-a"]);
    expect(st.calls).toContainEqual(["eq","branch_id","branch-a"]);
  });
});

describe("archived registry server pagination",()=>{
  const get=(query:string)=>new Request("https://pos.example/api/pos/tax-invoices/profiles?"+query);
  it("searches scoped archived records before range, including records beyond first 100",async()=>{
    st.archivedRows=[{id,tax_id:"0125561003169",is_active:false}];st.archivedCount=121;
    const res=await GET(get("q=0125561003169&page=12"));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({total:121,page:12,page_size:10,profiles:[{id,invoice_count:1200,last_issued_at:"2026-12-01T00:00:00Z"}]});
    expect(st.calls).toContainEqual(["eq","tenant_id","tenant-a"]);
    expect(st.calls).toContainEqual(["eq","branch_id","branch-a"]);
    expect(st.calls).toContainEqual(["eq","is_active",false]);
    expect(st.calls).toContainEqual(["ilike","tax_id","%0125561003169%"]);
    expect(st.calls).toContainEqual(["range",110,119]);
    expect(st.calls.findIndex(x=>x[0]==="ilike")).toBeLessThan(st.calls.findIndex(x=>x[0]==="range"));
    expect(st.calls).toContainEqual(["order","id",{ascending:true}]);
    expect(st.calls).toContainEqual(["eq","profile_id",id]);
  });
  it("searches name server-side; rejects wildcard input and invalid page",async()=>{
    expect((await GET(get("q="+encodeURIComponent("บริษัท ทดสอบ")+"&page=1"))).status).toBe(200);
    expect(st.calls).toContainEqual(["ilike","display_name","%บริษัท ทดสอบ%"]);
    st.calls=[];
    for(const q of ["page=0","page=-1","page=1000000","q=%25","q=*"]) expect((await GET(get(q))).status).toBe(422);
    expect(st.calls).toHaveLength(0);
  });
  it("denies archived lookup to cashier",async()=>{
    st.role="cashier";expect((await GET(get("page=1"))).status).toBe(403);expect(st.calls).toHaveLength(0);
  });
});

describe("DBD external lookup quotas",()=>{
  beforeEach(()=>{ vi.stubEnv("POS_TAX_DBD_LOOKUP_ENABLED", "true"); });
  const body={action:"lookup",tax_id:"0125561003169",entity_type:"company"};
  it("blocks a limited actor before consuming the tenant quota or contacting DBD",async()=>{
    st.row=null;
    st.rateLimit.mockResolvedValueOnce({ok:false,source:"memory",retryAfterSeconds:31});
    const res=await POST(request(body));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("31");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(st.rateLimit).toHaveBeenCalledTimes(1);
    expect(st.lookup).not.toHaveBeenCalled();
  });
  it("blocks tenant-wide quota exhaustion after allowing the actor",async()=>{
    st.row=null;
    st.rateLimit.mockResolvedValueOnce({ok:true,source:"memory",retryAfterSeconds:0})
      .mockResolvedValueOnce({ok:false,source:"memory",retryAfterSeconds:17});
    const res=await POST(request(body));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("17");
    expect(st.lookup).not.toHaveBeenCalled();
  });
  it("fails closed on distributed backend outage without blocking existing profiles or archive",async()=>{
    st.rateLimit.mockResolvedValue({ok:false,source:"backend_unavailable",retryAfterSeconds:60});
    expect((await POST(request(body))).status).toBe(200);
    expect(st.rateLimit).not.toHaveBeenCalled();
    expect((await POST(request({action:"archive",profile_id:id}))).status).toBe(200);
    expect(st.rateLimit).not.toHaveBeenCalled();
    st.row=null;
    const res=await POST(request(body));
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(st.lookup).not.toHaveBeenCalled();
  });
  it("rejects invalid and unauthorized requests before the limiter",async()=>{
    st.row=null;
    expect((await POST(request({...body,tenant_id:"tenant-b"}))).status).toBe(422);
    expect((await POST(request(body,"https://evil.example"))).status).toBe(403);
    st.sessionBranch="branch-b";
    expect((await POST(request(body))).status).toBe(403);
    expect(st.rateLimit).not.toHaveBeenCalled();
    expect(st.lookup).not.toHaveBeenCalled();
  });
});
