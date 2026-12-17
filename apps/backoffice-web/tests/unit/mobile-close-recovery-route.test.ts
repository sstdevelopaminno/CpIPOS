import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({session:vi.fn(),pilot:vi.fn(),permission:vi.fn(),rpc:vi.fn(),abort:vi.fn(),cache:vi.fn(),enabled:vi.fn()}));
vi.mock("@/lib/server/mobile-counter-pilot-guard",()=>({requireMobileCounterSession:m.session,requireMobileCounterPilot:m.pilot}));
vi.mock("@/lib/pos-session-guard",()=>({PosGuardError:class extends Error{code="forbidden";status=403;},requirePermission:m.permission,updateCachedPosSessionShift:m.cache}));
vi.mock("@/lib/feature-gate",()=>({FeatureGateError:class extends Error{code="forbidden";status=403;}}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:()=>({rpc:m.rpc})}));
vi.mock("@/lib/retail-wholesale/mobile-transaction-contract",async original=>({
 ...await original<typeof import("@/lib/retail-wholesale/mobile-transaction-contract")>(),mobileCounterTransactionEnabled:m.enabled
}));
import {POST} from "@/app/api/mobile-counter/transactions/route";
const id=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const user={tenant_id:id(1),branch_id:id(2),user_id:id(3),id:id(4),device_id:id(5),role:"staff"};
const shift=id(6),origin="https://mobile.example.invalid";
const receipt={status:"closed",readOnly:true,closed:true,shiftId:shift,openingMinor:10000,cashSalesMinor:1840,expectedMinor:11840,actualMinor:11840,differenceMinor:0,saleCount:1,cashMatches:true,closedAt:"2026-12-17T08:00:00Z"};
function request(action="close_status",input:object={},header=shift,requestOrigin=origin){
 return new Request(origin+"/api/mobile-counter/transactions",{method:"POST",headers:{"content-type":"application/json",origin:requestOrigin,"x-mobile-shift":header},body:JSON.stringify({action,input})});
}
beforeEach(()=>{
 vi.resetAllMocks();vi.stubEnv("MOBILE_COUNTER_LOGIN_ORIGIN",origin);
 m.enabled.mockReturnValue(true);m.session.mockResolvedValue({scope:{session:user},shiftId:null});
 m.rpc.mockReturnValue({abortSignal:m.abort});m.abort.mockResolvedValue({data:receipt,error:null});
});
afterEach(()=>vi.unstubAllEnvs());
describe("mobile close receipt route (mocked server dependencies)",()=>{
 it("reads exactly one historical receipt with authenticated session after unbinding",async()=>{
  const result=await POST(request());expect(result.status).toBe(200);
  expect((await result.json()).data).toMatchObject({status:"closed",readOnly:true,actualMinor:11840});
  expect(m.session).toHaveBeenCalledTimes(1);expect(m.pilot).not.toHaveBeenCalled();
  expect(m.permission.mock.calls.map(c=>c[1])).toEqual(["sale:create","shift:close"]);
  expect(m.rpc.mock.calls).toEqual([["rw_mobile_close_receipt_v1",{p_tenant:user.tenant_id,p_branch:user.branch_id,p_actor:user.user_id,p_session:user.id,p_shift:shift}]]);
  expect(m.cache).not.toHaveBeenCalled();
 });
 it("denies other live shift, untrusted origin, disabled release and injected input",async()=>{
  m.session.mockResolvedValue({scope:{session:user},shiftId:id(99)});
  expect((await POST(request())).status).toBe(409);
  expect((await POST(request("close_status",{},shift,"https://foreign.invalid"))).status).toBe(403);
  expect((await POST(request("close_status",{shiftId:id(99)}))).status).toBe(422);
  m.enabled.mockReturnValue(false);expect((await POST(request())).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it("normal financial close still requires the active shift guard",async()=>{
  m.pilot.mockResolvedValue({scope:{session:user},shift:{id:id(99)}});
  expect((await POST(request("close",{actualMinor:11840}))).status).toBe(409);
  expect(m.pilot).toHaveBeenCalledTimes(1);expect(m.session).not.toHaveBeenCalled();expect(m.rpc).not.toHaveBeenCalled();
 });
});
