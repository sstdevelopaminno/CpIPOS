import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createHash,randomUUID} from "node:crypto";
// Exercise the actual HTTP route and requirePrintAgent key hashing and cache.
// Database and subscription/feature dependencies are synthetic, not real hardware.
const m=vi.hoisted(()=>({from:vi.fn(),rpc:vi.fn(),mode:vi.fn(),life:vi.fn(),feature:vi.fn()}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:()=>({from:m.from,rpc:m.rpc}),getSupabaseServiceClient:()=>({from:m.from,rpc:m.rpc})}));
vi.mock("@/lib/audit-log",()=>({appendAuditLog:vi.fn()}));
vi.mock("@/lib/printing/print-execution-data-plane",()=>({getPrintExecutionDataPlaneClient:vi.fn()}));
vi.mock("@/lib/services/pos-subscription-lifecycle-guard-service",()=>({loadPosSubscriptionLifecycleGuard:m.life}));
vi.mock("@/lib/server/custom-stock-ui-policy",()=>({getCustomPosStockUiMode:m.mode}));
vi.mock("@/lib/pos-api-feature-guard",()=>({requirePosApiFeature:m.feature,featureGateFail:()=>null}));
import {POST} from "@/app/api/print-agent/v1/labels/route";
const tenant="11111111-1111-4111-8111-111111111111",branch="22222222-2222-4222-8222-222222222222";
const agent="33333333-3333-4333-8333-333333333333",printer="44444444-4444-4444-8444-444444444444";
const media="55555555-5555-4555-8555-555555555555",job="66666666-6666-4666-8666-666666666666",token="77777777-7777-4777-8777-777777777777";
const protocol="rw_label_sheet_v1",scope={p_tenant:tenant,p_branch:branch,p_device:"QA-1",p_agent:agent};
let key:string;
let row:Record<string,unknown>;
const hash=(value:string)=>createHash("sha256").update(value,"utf8").digest("hex");
function req(action:string,patch:Record<string,unknown>={},credential:string|null=key){
 return new Request("http://127.0.0.1:3000/api/print-agent/v1/labels",{method:"POST",headers:{"content-type":"application/json",...(credential?{"x-print-agent-key":credential}:{})},body:JSON.stringify({protocol,action,...patch})});
}
beforeEach(()=>{
 vi.resetAllMocks();
 vi.stubEnv("RW_LABEL_REHEARSAL_ENABLED","true");vi.stubEnv("RW_LABEL_ANDROID_USB_QA_ENABLED","");vi.stubEnv("VERCEL","");vi.stubEnv("VERCEL_ENV","");vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL","http://127.0.0.1:54321");
 key="synthetic-"+randomUUID();
 row={id:agent,tenant_id:tenant,branch_id:branch,device_code:"QA-1",status:"active",api_key_hash:hash(key)};
 m.from.mockImplementation((table:string)=>{
  if(table!=="print_agents")throw Error("unexpected table");
  const filters:Array<[string,unknown]>=[];
  const builder={select:()=>builder,eq:(k:string,v:unknown)=>{filters.push([k,v]);return builder;},
   maybeSingle:async()=>({data:filters.every(([k,v])=>row[k]===v)?{...row}:null,error:null})};
  return builder;
 });
 m.mode.mockResolvedValue("retail_wholesale");m.life.mockResolvedValue({locked:false,exempt:false});m.feature.mockResolvedValue(undefined);
 m.rpc.mockImplementation(async(name:string)=>({data:["rw_label_claim_rehearsal","rw_label_android_usb_claim_rehearsal"].includes(name)?[{id:job,claim_token:token,payload:{protocol}}]:true,error:null}));
});
afterEach(()=>vi.unstubAllEnvs());
describe("RW label agent authenticated route contract",()=>{
 it("denies missing and invalid actual agent keys before any queue RPC",async()=>{
  expect((await POST(req("claim",{printerId:printer,mediaId:media},null))).status).toBe(401);
  expect((await POST(req("claim",{printerId:printer,mediaId:media},"wrong-"+randomUUID()))).status).toBe(401);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it("fails closed on production, wrong protocol and missing exact media",async()=>{
  vi.stubEnv("VERCEL_ENV","production");
  expect((await POST(req("claim",{printerId:printer,mediaId:media}))).status).toBe(503);
  vi.stubEnv("VERCEL_ENV","");
  expect((await POST(req("claim",{protocol:"receipt_html_v1",printerId:printer,mediaId:media}))).status).toBe(422);
  expect((await POST(req("claim",{printerId:printer}))).status).toBe(422);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it("binds heartbeat, claim, ACK and recovery exclusively to authenticated agent identity",async()=>{
  const injection={tenantId:media,branchId:media,agentId:media,deviceCode:"OTHER"};
  const beat=await POST(req("heartbeat",{...injection,printerId:printer,mediaId:media}));
  expect(beat.status).toBe(200);expect(beat.headers.get("Cache-Control")).toContain("no-store");
  expect((await beat.json()).data).toEqual({ready:true,agentId:agent,printerId:printer,mediaId:media});
  expect(m.rpc).toHaveBeenCalledWith("rw_label_heartbeat_rehearsal",{...scope,p_printer:printer,p_media:media});
  const claim=await POST(req("claim",{...injection,printerId:printer,mediaId:media}));
  expect(claim.status).toBe(200);expect((await claim.json()).data.jobs[0].id).toBe(job);
  expect(m.rpc).toHaveBeenCalledWith("rw_label_claim_rehearsal",{...scope,p_printer:printer,p_media:media,p_protocol:protocol});
  const ack=await POST(req("finish",{...injection,jobId:job,claimToken:token,ack:true}));
  expect(ack.status).toBe(200);expect((await ack.json()).data.physical_print_confirmed).toBe(false);
  expect(m.rpc).toHaveBeenCalledWith("rw_label_finish_rehearsal",{...scope,p_id:job,p_token:token,p_ack:true});
  const recovery=await POST(req("recover_ack",{...injection,jobId:job}));
  expect(recovery.status).toBe(200);expect((await recovery.json()).data.physical_print_confirmed).toBe(false);
  expect(m.rpc).toHaveBeenCalledWith("rw_label_recover_ack_rehearsal",{...scope,p_id:job});
 });
 it("requires separate local USB flag and forwards only exact hardware evidence with authenticated scope",async()=>{
  const usb={fingerprint:"usb-sha256:"+"a".repeat(64),firmware:"synthetic",gapMm:2.5};
  const body={printerId:printer,mediaId:media,usb};
  expect((await POST(req("heartbeat",body))).status).toBe(503);
  expect(m.rpc).not.toHaveBeenCalled();
  vi.stubEnv("RW_LABEL_ANDROID_USB_QA_ENABLED","true");
  expect((await POST(req("heartbeat",{...body,usb:{...usb,gapMm:2.345}}))).status).toBe(422);
  expect((await POST(req("claim",{...body,usb:{...usb,approved:true}}))).status).toBe(422);
  expect(m.rpc).not.toHaveBeenCalled();
  expect((await POST(req("heartbeat",body))).status).toBe(200);
  const args={...scope,p_printer:printer,p_media:media,p_usb:usb.fingerprint,p_firmware:usb.firmware,p_gap:usb.gapMm};
  expect(m.rpc).toHaveBeenCalledWith("rw_label_android_usb_heartbeat_rehearsal",args);
  expect((await POST(req("claim",body))).status).toBe(200);
  expect(m.rpc).toHaveBeenCalledWith("rw_label_android_usb_claim_rehearsal",args);
  m.rpc.mockResolvedValue({data:false,error:null});
  expect((await POST(req("heartbeat",body))).status).toBe(409);
  vi.stubEnv("VERCEL_ENV","production");
  expect((await POST(req("claim",body))).status).toBe(503);
 });
 it("rejects a rotated key or blocked agent even after real auth cache warmup",async()=>{
  expect((await POST(req("heartbeat",{printerId:printer,mediaId:media}))).status).toBe(200);
  m.rpc.mockClear();row.api_key_hash=hash("rotated");
  expect((await POST(req("claim",{printerId:printer,mediaId:media}))).status).toBe(403);
  row.api_key_hash=hash(key);row.status="blocked";
  expect((await POST(req("recover_ack",{jobId:job}))).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it("rejects unavailable entitlement and subscription before claim; never invents physical success",async()=>{
  m.mode.mockResolvedValue("optical");
  expect((await POST(req("claim",{printerId:printer,mediaId:media}))).status).toBe(403);
  m.mode.mockResolvedValue("retail_wholesale");m.life.mockResolvedValue({locked:true,exempt:false});
  expect((await POST(req("heartbeat",{printerId:printer,mediaId:media}))).status).toBe(423);
  expect(m.rpc).not.toHaveBeenCalled();
  m.rpc.mockResolvedValue({data:false,error:null});
  expect((await POST(req("finish",{jobId:job,claimToken:token,ack:false}))).status).toBe(409);
  expect((await POST(req("recover_ack",{jobId:job}))).status).toBe(409);
 });
});
