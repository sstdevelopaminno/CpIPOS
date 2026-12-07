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
import {renderOpticalDepositReceipt80mm} from "@/lib/optical/optical-deposit-receipt-80mm";
import {buildOpticalPickupBarcode} from "@/lib/optical/optical-deposit-contract";
const order="1e4823a4-0000-4000-8000-000000000001",payment="a0000000-0000-4000-8000-000000000002",requestId="b0000000-0000-4000-8000-000000000003";
const params={params:Promise.resolve({workOrderId:order})};
const endpoint="https://pos.example/api/pos/optical/work-orders/"+order+"/print";
const req=(query="")=>new Request(endpoint+query,{method:"POST",headers:{origin:"https://pos.example","X-Optical-Print-Request":requestId}});
function route(width:58|80){
 return {printer:{id:"printer",tenant_id:"tenant",branch_id:"branch",printer_name:"thermal",paper_width_mm:width},copies:1,source:"device",purpose:"work_order",printerDeviceId:"device",runtimeDeviceCode:"POS-001"};
}
const ledger=()=>{const q={select:vi.fn(),eq:vi.fn(),order:vi.fn(),limit:vi.fn(),maybeSingle:vi.fn(async()=>({data:{id:payment},error:null}))};for(const fn of [q.select,q.eq,q.order,q.limit])fn.mockReturnValue(q);return q;};
const history=(data:unknown[]=[])=>{const q={select:vi.fn(),eq:vi.fn(),is:vi.fn(),limit:vi.fn(async()=>({data,error:null}))};for(const fn of [q.select,q.eq,q.is])fn.mockReturnValue(q);return q;};
function renderedReceipt(request:Request,paid=false){
 const width=new URL(request.url).searchParams.get("width")==="58"?58:80;
 return new Response(renderOpticalDepositReceipt80mm({
  bill:{tenantId:"tenant",branchId:"branch",orderId:order,currencyCode:"LAK",totalAmount:1000,paidAmount:paid?1000:500,status:paid?"paid":"partially_paid"},
  receiptNumber:"QA-001",storeName:"Test Optical",branchName:"Test branch",createdAtIso:"2026-12-05T06:00:00Z",
  cashierName:"QA",paymentMethod:"cash",receiptWidthMm:width,items:[{description:"Frames",quantity:1,lineTotal:1000}]
 }),{headers:{"X-Optical-Receipt-State":paid?"paid":"partial","X-Optical-Receipt-Language":"th"}});
}
beforeEach(()=>{
 vi.resetAllMocks();
 m.scope.mockResolvedValue({session:{tenant_id:"tenant",branch_id:"branch",user_id:"actor",role:"owner",device_code:"POS-001"}});
 m.finance.mockResolvedValue(true);
 m.routes.mockResolvedValue([route(80)]);
 m.from.mockImplementation((table:string)=>table==="optical_payment_ledger"?ledger():history());
 m.receipt.mockImplementation(async(request:Request)=>renderedReceipt(request));
 m.enqueue.mockResolvedValue({status:"pending"});
});
describe("Optical booking thermal print route",()=>{
 it("enables configured printer for a real work order ID and passes session device",async()=>{
  const result=await GET(new Request(endpoint),params);
  expect(result.status).toBe(200);
  expect((await result.json()).data).toMatchObject({configured:true,paper_width_mm:80});
  expect(m.routes).toHaveBeenCalledWith(expect.objectContaining({runtimeDeviceCode:"POS-001",purpose:"work_order"}));
 });
 it("keeps Android and Windows work-order receipts isolated when both share a POS code",async()=>{
  const android={...route(58),printer:{...route(58).printer,id:"android",connection_type:"BLUETOOTH_BRIDGE",metadata:{bluetooth_address:"10:20:30:40:50:60"}}};
  const windows={...route(80),printer:{...route(80).printer,id:"windows",connection_type:"LOCAL_BRIDGE",metadata:{target_runtime:"windows_native"}}};
  m.routes.mockResolvedValue([windows,android]);
  for(const runtime of ["android","windows"]){
   const result=await POST(new Request(endpoint+"?payment_id="+payment,{method:"POST",headers:{origin:"https://pos.example","X-Optical-Print-Request":requestId,"X-Optical-Print-Runtime":runtime}}),params);
   expect(result.status).toBe(200);
   expect(m.enqueue.mock.lastCall?.[0].printer.id).toBe(runtime);
   const html=m.enqueue.mock.lastCall?.[0].metadata.payload_html;
   expect(html).toContain('class="qr"');
   expect(html).toContain(buildOpticalPickupBarcode(order));
   expect(html).not.toContain('class="barcode"');
  }
 });
 it.each(["NETWORK_ESC_POS","STAR_WEBPRNT"])("preserves configured %s work-order printer on Windows",async connection_type=>{
  const network={...route(80),printer:{...route(80).printer,id:"network",connection_type,metadata:{}}};
  m.routes.mockResolvedValue([network]);
  const headers={origin:"https://pos.example","X-Optical-Print-Request":requestId,"X-Optical-Print-Runtime":"windows"};
  const check=await GET(new Request(endpoint,{headers}),params);
  expect((await check.json()).data).toMatchObject({configured:true});
  const result=await POST(new Request(endpoint+"?payment_id="+payment,{method:"POST",headers}),params);
  expect(result.status).toBe(200);
  expect(m.enqueue.mock.lastCall?.[0].printer.id).toBe("network");
 });
 it("does not send Android work-order receipts to a Windows-only profile",async()=>{
  const windows={...route(80),printer:{...route(80).printer,metadata:{target_runtime:"windows_native"}}};
  m.routes.mockResolvedValue([windows]);
  const result=await POST(new Request(endpoint,{method:"POST",headers:{origin:"https://pos.example","X-Optical-Print-Request":requestId,"X-Optical-Print-Runtime":"android"}}),params);
  expect(result.status).toBe(409);
  expect(result.headers.get("X-Optical-Print-State")).toBe("not-enqueued");
  expect(m.enqueue).not.toHaveBeenCalled();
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
 function copyHistory(originalStatus:string,existingStatus?:string,unresolved=false,predecessorId=requestId){
  const q=(data:unknown)=>{const x={select:vi.fn(),eq:vi.fn(),order:vi.fn(),limit:vi.fn(),maybeSingle:vi.fn(async()=>({data,error:null}))};for(const fn of [x.select,x.eq,x.order,x.limit])fn.mockReturnValue(x);return x;};
  const outstanding={select:vi.fn(),eq:vi.fn(),neq:vi.fn(),limit:vi.fn(async()=>({data:unresolved?[{id:"pending"}]:[],error:null}))};
  for(const fn of [outstanding.select,outstanding.eq,outstanding.neq])fn.mockReturnValue(outstanding);
  const sequence=[history(),q({id:"original",status:originalStatus}),q(existingStatus?{id:"copy",status:existingStatus}:null),q({id:predecessorId,status:"printed"}),outstanding];
  m.from.mockImplementation((table:string)=>table==="optical_payment_ledger"?ledger():sequence.shift());
 }
 it("queues one marked copy only for a confirmed original and authorized manager",async()=>{
  copyHistory("printed");
  m.receipt.mockImplementation(async(request:Request)=>renderedReceipt(request));
  const result=await POST(copyReq(),params);
  expect(result.status).toBe(200);
  expect(m.enqueue).toHaveBeenCalledTimes(1);
  expect(m.enqueue).toHaveBeenCalledWith(expect.objectContaining({idempotencyKey:"optical:copy:"+payment+":"+requestId,metadata:expect.objectContaining({optical_reprint:true,reprint_authorized_by:"actor",quarantine_replay_allowed:false,payload_html:expect.stringContaining("สำเนา / COPY")})}));
 });
 it.each(['<img class="barcode" src="data:image/svg+xml;base64,abc">','<img class="qr" src="https://example.org/qr.svg">','<div class="qr"></div><img src="data:image/svg+xml;base64,abc">'])("rejects missing or incorrect QR before queueing",async html=>{
  m.receipt.mockResolvedValue(new Response(html));
  const result=await POST(req(),params);
  expect(result.status).toBe(503);
  expect(result.headers.get("X-Optical-Print-State")).toBe("not-enqueued");
  expect(m.enqueue).not.toHaveBeenCalled();
 });
 it.each([58,80] as const)("queues a fully paid %s mm receipt without QR",async width=>{
  m.routes.mockResolvedValue([route(width)]);
  m.receipt.mockImplementation(async(request:Request)=>renderedReceipt(request,true));
  const result=await POST(req("?payment_id="+payment),params);
  expect(result.status).toBe(200);
  const html=m.enqueue.mock.lastCall?.[0].metadata.payload_html;
  expect(html).toContain('data-optical-paid-in-full="true"');
  expect(html).not.toContain('class="qr"');
 });
 it("rejects a partial receipt mislabeled as fully paid",async()=>{
  m.receipt.mockImplementation(async(request:Request)=>new Response(await renderedReceipt(request).text(),{headers:{"X-Optical-Receipt-State":"paid"}}));
  expect((await POST(req(),params)).status).toBe(503);
  expect(m.enqueue).not.toHaveBeenCalled();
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

 it("rejects a distinct stale copy predecessor even when all jobs are printed",async()=>{
  copyHistory("printed",undefined,false,"c0000000-0000-4000-8000-000000000004");
  expect((await POST(copyReq(),params)).status).toBe(409);
  expect(m.enqueue).not.toHaveBeenCalled();
 });
 it("concurrent copy requests for the same predecessor share one database unique slot",async()=>{
  const rows=new Map<string,{status:string}>();
  // Simulate two requests reading the same acknowledged predecessor before either insert.
  m.from.mockImplementation((table:string)=>{
   if(table==="optical_payment_ledger")return ledger();
   const eq=vi.fn(),select=vi.fn(),order=vi.fn(),limit=vi.fn(),is=vi.fn(),neq=vi.fn();
   const filters=new Map<string,string>();
   const q={select,eq,order,limit,is,neq,maybeSingle:vi.fn(async()=>({data:filters.has("idempotency_key")?(filters.get("idempotency_key")!.startsWith("optical:original:")?{id:requestId,status:"printed"}:null):{id:requestId,status:"printed"},error:null}))};
   eq.mockImplementation((k:string,v:string)=>{filters.set(k,v);return q;});
   for(const fn of [select,order,is,neq])fn.mockReturnValue(q);
   // Both limit(1) history and predecessor query share the same fluent mock.
   limit.mockImplementation(()=>Object.assign(q,{then:(resolve:(x:unknown)=>void)=>resolve({data:[],error:null})}));
   return q;
  });
  m.receipt.mockImplementation(async(request:Request)=>renderedReceipt(request));
  m.enqueue.mockImplementation(async(input:{idempotencyKey:string})=>{
   const prior=rows.get(input.idempotencyKey);if(prior)return prior;
   const job={status:"pending"};rows.set(input.idempotencyKey,job);return job;
  });
  const results=await Promise.all([POST(copyReq(),params),POST(copyReq(),params)]);
  expect(results.map(r=>r.status)).toEqual([200,200]);
  expect(rows.size).toBe(1);
  expect([...rows.keys()]).toEqual(["optical:copy:"+payment+":"+requestId]);
 });
});
