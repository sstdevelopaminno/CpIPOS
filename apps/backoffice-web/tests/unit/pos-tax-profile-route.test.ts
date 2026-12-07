import { beforeEach, describe, expect, it, vi } from "vitest";
const st = vi.hoisted(() => ({
  role:"owner", tenant:"tenant-a", branch:"branch-a", sessionTenant:"tenant-a", sessionBranch:"branch-a",
  row:{id:"00000000-0000-4000-8000-000000000001",tax_id:"0125561003169",entity_type:"company",is_active:true} as Record<string,unknown>|null,
  error:null as {code:string}|null, calls:[] as Array<unknown[]>, audit:vi.fn(), lookup:vi.fn()
}));
vi.mock("@/lib/pos-api-auth",()=>({getPosApiAuthContext:async()=>({tenantId:st.tenant,branchId:st.branch,userId:"actor-a",branchRole:st.role,platformRole:"staff"})}));
vi.mock("@/lib/pos-session-guard",()=>({requirePosSession:async()=>({session:{tenant_id:st.sessionTenant,branch_id:st.sessionBranch}})}));
vi.mock("@/lib/audit-log",()=>({appendAuditLog:st.audit}));
vi.mock("@/lib/pos-tax-juristic-lookup",()=>({isJuristicLookupId:(x:unknown)=>x==="0125561003169",lookupDbdJuristic:st.lookup}));
vi.mock("@/lib/supabase-admin",()=>({getSupabaseServiceClient:()=>({
  from:(table:string)=>{
    st.calls.push(["from",table]);
    const q={select:(...args:unknown[])=>{st.calls.push(["select",...args]);return q;},
      update:(...args:unknown[])=>{st.calls.push(["update",...args]);return q;},
      eq:(...args:unknown[])=>{st.calls.push(["eq",...args]);return q;},
      order:(...args:unknown[])=>{st.calls.push(["order",...args]);return q;},
      limit:(...args:unknown[])=>{st.calls.push(["limit",...args]);return q;},
      maybeSingle:async()=>({data:st.row,error:st.error})};
    return q;
  }
})}));
import { POST } from "@/app/api/pos/tax-invoices/profiles/route";
const id="00000000-0000-4000-8000-000000000001";
const request=(body:unknown,origin="https://pos.example")=>new Request("https://pos.example/api/pos/tax-invoices/profiles",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
beforeEach(()=>{
  Object.assign(st,{role:"owner",tenant:"tenant-a",branch:"branch-a",sessionTenant:"tenant-a",sessionBranch:"branch-a",row:{id,tax_id:"0125561003169",entity_type:"company",is_active:true},error:null,calls:[]});
  st.audit.mockReset().mockResolvedValue({inserted:true});
  st.lookup.mockReset().mockResolvedValue({status:"found"});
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
  it("returns existing or archived status in local scope without contacting DBD",async()=>{
    const body={action:"lookup",tax_id:"0125561003169",entity_type:"company"};
    expect((await (await POST(request(body))).json()).data.status).toBe("existing");
    st.row={...st.row,is_active:false};
    expect((await (await POST(request(body))).json()).data.status).toBe("archived");
    expect(st.lookup).not.toHaveBeenCalled();
  });
  it("calls DBD only when scoped registry has no matching ID; denies individual lookup",async()=>{
    st.row=null;
    const body={action:"lookup",tax_id:"0125561003169",entity_type:"company"};
    expect((await POST(request({...body,entity_type:"individual"}))).status).toBe(422);
    expect(st.lookup).not.toHaveBeenCalled();
    expect((await (await POST(request(body))).json()).data.status).toBe("found");
    expect(st.lookup).toHaveBeenCalledWith("0125561003169");
    expect(st.calls).toContainEqual(["eq","tenant_id","tenant-a"]);
    expect(st.calls).toContainEqual(["eq","branch_id","branch-a"]);
  });
});
