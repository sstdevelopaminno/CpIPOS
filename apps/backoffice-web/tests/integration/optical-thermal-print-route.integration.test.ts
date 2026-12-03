import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({
 scope:vi.fn(),permission:vi.fn(),finance:vi.fn(),routes:vi.fn(),enqueue:vi.fn(),from:vi.fn(),receipt:vi.fn()
}));
vi.mock("@/lib/pos-session-guard",()=>({
 PosGuardError:class extends Error{code="denied";status=403;},
 requirePosSession:m.scope,requirePermission:m.permission
}));
vi.mock("@/lib/server/optical-finance-policy",()=>({requireOpticalFinanceModule:m.finance}));
vi.mock("@/lib/printing/printer-routing-service",()=>({resolvePrinterRoutes:m.routes}));
vi.mock("@/lib/printing/print-service",()=>({enqueuePrintJob:m.enqueue}));
vi.mock("@/lib/supabase-admin",()=>({getSupabaseServiceClient:()=>({from:m.from})}));
vi.mock("@/app/api/pos/optical/work-orders/[workOrderId]/deposit-receipt/route",()=>({GET:m.receipt}));
import {GET,POST} from "../../src/app/api/pos/optical/work-orders/[workOrderId]/print/route";
const order="1e4823a4-0000-4000-8000-000000000001",payment="a0000000-0000-4000-8000-000000000002",requestId="b0000000-0000-4000-8000-000000000003";
const params={params:Promise.resolve({workOrderId:order})};
const endpoint="https://pos.example/api/pos/optical/work-orders/"+order+"/print";
const req=(query="")=>new Request(endpoint+query,{method:"POST",headers:{origin:"https://pos.example","X-Optical-Print-Request":requestId}});
function route(width:58|80){
 return {printer:{id:"printer",tenant_id:"tenant",branch_id:"branch",printer_name:"thermal",paper_width_mm:width},copies:1,source:"device",purpose:"work_order",printerDeviceId:"device",runtimeDeviceCode:"POS-001"};
}
const ledger=()=>{const q={select:vi.fn(),eq:vi.fn(),order:vi.fn(),limit:vi.fn(),maybeSingle:vi.fn(async()=>({data:{id:payment},error:null}))};for(const fn of [q.select,q.eq,q.order,q.limit])fn.mockReturnValue(q);return q;};
const history=(data:unknown[]=[])=>{const q={select:vi.fn(),eq:vi.fn(),is:vi.fn(),limit:vi.fn(async()=>({data,error:null}))};for(const fn of [q.select,q.eq,q.is])fn.mockReturnValue(q);return q;};
beforeEach(()=>{
 vi.resetAllMocks();
 m.scope.mockResolvedValue({session:{tenant_id:"tenant",branch_id:"branch",user_id:"actor",role:"owner",device_code:"POS-001"}});
 m.finance.mockResolvedValue(true);
 m.routes.mockResolvedValue([route(80)]);
 m.from.mockImplementation((table:string)=>table==="optical_payment_ledger"?ledger():history());
 m.receipt.mockImplementation(async()=>new Response('<img class="barcode" src="data:image/svg+xml;base64,abc">'));
 m.enqueue.mockResolvedValue({status:"pending"});
});
describe("Optical booking thermal print route",()=>{
 it("enables configured printer for a real work order ID and passes session device",async()=>{
  const result=await GET(new Request(endpoint),params);
  expect(result.status).toBe(200);
  expect((await result.json()).data).toMatchObject({configured:true,paper_width_mm:80});
  expect(m.routes).toHaveBeenCalledWith(expect.objectContaining({runtimeDeviceCode:"POS-001",purpose:"work_order"}));
 });
 it.each([58,80] as const)("queues the committed receipt at configured %s mm",async width=>{
  m.routes.mockResolvedValue([route(width)]);
  const q=ledger();m.from.mockImplementation((table:string)=>table==="optical_payment_ledger"?q:history());
  const result=await POST(req("?payment_id="+payment.toUpperCase()),params);
  expect(result.status).toBe(200);
  expect(q.eq.mock.calls).toEqual([["tenant_id","tenant"],["branch_id","branch"],["work_order_id",order],["id",payment]]);
  const rendered=new URL((m.receipt.mock.calls[0][0] as Request).url);
  expect(rendered.searchParams.get("width")).toBe(String(width));
  expect(rendered.searchParams.get("payment_id")).toBe(payment);
  expect(m.enqueue).toHaveBeenCalledTimes(1);
  expect(m.enqueue).toHaveBeenCalledWith(expect.objectContaining({orderId:null,printerRole:"receipt",idempotencyKey:"optical:original:"+payment+":1",metadata:expect.objectContaining({paper_width_mm:width,optical_payment_id:payment,routing_runtime_device_code:"POS-001"})}));
 });
 it("uses the same authoritative key for older callers and active print status",async()=>{
  m.enqueue.mockResolvedValue({status:"printing"});
  expect((await POST(req(),params)).status).toBe(200);
  expect(m.enqueue.mock.calls[0][0].idempotencyKey).toBe("optical:original:"+payment+":1");
 });
 it("blocks an ambiguous legacy job before enqueue",async()=>{
  m.from.mockImplementation((table:string)=>table==="optical_payment_ledger"?ledger():history([{id:"legacy"}]));
  const result=await POST(req(),params);
  expect(result.status).toBe(409);
  expect(result.headers.get("X-Optical-Print-State")).toBe("not-enqueued");
  expect(m.enqueue).not.toHaveBeenCalled();
 });
 it("does not label an ambiguous enqueue error safe to retry",async()=>{
  m.enqueue.mockRejectedValue(Error("connection lost"));
  const result=await POST(req(),params);
  expect(result.status).toBe(503);
  expect(result.headers.get("X-Optical-Print-State")).toBeNull();
 });
 it("does not enqueue if no scoped payment is found",async()=>{
  const q=ledger();q.maybeSingle.mockResolvedValue({data:null as unknown as {id:string},error:null});
  m.from.mockImplementation((table:string)=>table==="optical_payment_ledger"?q:history());
  expect((await POST(req(),params)).status).toBe(409);
  expect(m.enqueue).not.toHaveBeenCalled();
 });

 it("reports already printed original without claiming a new queue job",async()=>{
  m.enqueue.mockResolvedValue({status:"printed"});
  const result=await POST(req("?payment_id="+payment),params);
  expect((await result.json()).data).toMatchObject({queued:0,alreadyPrinted:true,statuses:["printed"]});
  expect(m.enqueue.mock.calls[0][0].idempotencyKey).toBe("optical:original:"+payment+":1");
 });
 const copyReq=()=>new Request(endpoint+"?payment_id="+payment,{method:"POST",headers:{origin:"https://pos.example","X-Optical-Print-Request":requestId,"X-Optical-Print-Mode":"copy"}});
 function copyHistory(originalStatus:string,existingStatus?:string,unresolved=false){
  const q=(data:unknown)=>{const x={select:vi.fn(),eq:vi.fn(),maybeSingle:vi.fn(async()=>({data,error:null}))};x.select.mockReturnValue(x);x.eq.mockReturnValue(x);return x;};
  const outstanding={select:vi.fn(),eq:vi.fn(),neq:vi.fn(),limit:vi.fn(async()=>({data:unresolved?[{id:"pending"}]:[],error:null}))};
  for(const fn of [outstanding.select,outstanding.eq,outstanding.neq])fn.mockReturnValue(outstanding);
  const sequence=[history(),q({id:"original",status:originalStatus}),q(existingStatus?{id:"copy",status:existingStatus}:null),outstanding];
  m.from.mockImplementation((table:string)=>table==="optical_payment_ledger"?ledger():sequence.shift());
 }
 it("queues one marked copy only for a confirmed original and authorized manager",async()=>{
  copyHistory("printed");
  m.receipt.mockResolvedValue(new Response('<main class="receipt"><img class="barcode" src="data:image/svg+xml;base64,abc"></main>'));
  const result=await POST(copyReq(),params);
  expect(result.status).toBe(200);
  expect(m.enqueue).toHaveBeenCalledTimes(1);
  expect(m.enqueue).toHaveBeenCalledWith(expect.objectContaining({idempotencyKey:"optical:copy:"+payment+":"+requestId,metadata:expect.objectContaining({optical_reprint:true,reprint_authorized_by:"actor",quarantine_replay_allowed:false,payload_html:expect.stringContaining("สำเนา / COPY")})}));
 });
 it("does not authorize a staff copy",async()=>{
  m.scope.mockResolvedValue({session:{tenant_id:"tenant",branch_id:"branch",user_id:"actor",role:"staff",device_code:"POS-001"}});
  expect((await POST(copyReq(),params)).status).toBe(403);
  expect(m.enqueue).not.toHaveBeenCalled();
 });
 it("refuses a copy while the original is unresolved",async()=>{
  copyHistory("printing");
  expect((await POST(copyReq(),params)).status).toBe(409);
  expect(m.enqueue).not.toHaveBeenCalled();
 });
 it("does not enqueue another copy when a matching request was printed",async()=>{
  copyHistory("printed","printed");
  const result=await POST(copyReq(),params);
  expect((await result.json()).data).toMatchObject({queued:0,alreadyPrinted:true});
  expect(m.enqueue).not.toHaveBeenCalled();
 });
 it("holds a new copy while prior print outcome remains unresolved",async()=>{
  copyHistory("printed",undefined,true);
  expect((await POST(copyReq(),params)).status).toBe(409);
  expect(m.enqueue).not.toHaveBeenCalled();
 });
});
