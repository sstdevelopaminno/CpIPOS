import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const mocks=vi.hoisted(()=>({
 cleanup:undefined as undefined|(()=>void),
 bridge:vi.fn(()=>true),ready:vi.fn(()=>true),spool:vi.fn(async()=>({spoolJobId:"fixture-spool"})),
 drawer:vi.fn(async()=>({spoolJobId:"fixture-drawer"}))
}));
vi.mock("react",()=>({useEffect:(fn:()=>undefined|(()=>void))=>{mocks.cleanup=fn();}}));
vi.mock("@/lib/printing/windows-local-printer-test",()=>({
 hasLocalWindowsPrintBridge:mocks.bridge,hasReadyWindowsPrintBridge:mocks.ready,printWindowsReceiptHtml:mocks.spool,
 openWindowsCashDrawerJob:mocks.drawer,prewarmWindowsHtmlRenderer:vi.fn(async()=>{}),
 resetWindowsHtmlWarmup:vi.fn(),setCoreWindowsPrintAcceleration:vi.fn(),
 prepareCoreWindowsReceiptLogo:vi.fn(),prepareRwWindowsReceiptLogo:vi.fn(),primeCoreSaleReceiptLogo:vi.fn()
}));
import {WindowsNativePrintAgent} from "@/components/printing/windows-native-print-agent";
const reply=(data:unknown)=>new Response(JSON.stringify({data}),{status:200});
const fast={jobs:[],fast_wake:true,prewarm_fast_html:true};
let events:EventTarget,storage:Map<string,string>;
let requests:Array<Record<string,unknown>>;
function mount(handler:(body:Record<string,unknown>)=>Promise<Response>){
 vi.stubGlobal("fetch",vi.fn(async(_url:unknown,init:RequestInit)=>{
  const body=JSON.parse(String(init.body));requests.push(body);return handler(body);
 }));
 WindowsNativePrintAgent();
}
const wake=()=>events.dispatchEvent(new Event("cpi-windows-sale-print-wake"));
const tick=(ms:number)=>vi.advanceTimersByTimeAsync(ms);
beforeEach(()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-07T00:00:00Z"));
 requests=[];storage=new Map();events=new EventTarget();
 vi.stubGlobal("window",Object.assign(events,{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v)}}));
 vi.stubGlobal("document",Object.assign(new EventTarget(),{visibilityState:"visible"}));
 mocks.bridge.mockReturnValue(true);mocks.ready.mockReturnValue(true);mocks.spool.mockClear();mocks.drawer.mockClear();
});
afterEach(()=>{mocks.cleanup?.();mocks.cleanup=undefined;vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals();});
describe("727 real Windows agent effect with isolated queue and spool stubs",()=>{
 it("does not claim or spool when a native runtime exists but its bridge is not ready",async()=>{
  mocks.ready.mockReturnValue(false);
  mount(async()=>reply(fast));wake();await tick(30_000);
  expect(requests).toHaveLength(0);
  expect(mocks.spool).not.toHaveBeenCalled();expect(mocks.drawer).not.toHaveBeenCalled();
 });
 it("retains checkout wake arriving before slow first authenticated claim, without concurrent claims",async()=>{
  let finish!:(r:Response)=>void;
  mount(async()=>requests.length===1?new Promise<Response>(r=>{finish=r;}):reply(fast));
  wake();await tick(4500);expect(requests).toHaveLength(1);
  finish(reply(fast));await tick(0);await tick(1);
  expect(requests).toHaveLength(2);
  await tick(249);expect(requests).toHaveLength(3);
  expect(mocks.spool).not.toHaveBeenCalled();
 });
 it("does not grant the 250ms post-claim burst to non-enrolled printers",async()=>{
  let finish!:(r:Response)=>void;
  mount(async()=>requests.length===1?new Promise<Response>(r=>{finish=r;}):reply({jobs:[]}));
  wake();await tick(4500);finish(reply({jobs:[]}));await tick(1);
  expect(requests).toHaveLength(2);
  await tick(300);expect(requests).toHaveLength(2);
 });
 it("clears queued urgent wake on failed claim and retains 15s backoff",async()=>{
  let fail!:(e:Error)=>void;
  mount(async()=>requests.length===1?new Promise<Response>((_r,reject)=>{fail=reject;}):reply(fast));
  wake();await tick(1000);fail(Error("offline"));await tick(0);
  await tick(14999);expect(requests).toHaveLength(1);
  await tick(1);expect(requests).toHaveLength(2);
 });
 it("records the attempt before spool, ACKs once and refuses to physically replay the same job",async()=>{
  const job={id:"fixture-job",agent_attempt_id:"attempt-1",order_no:null,kind:"html",html:"<main>fixture</main>"};
  mocks.spool.mockImplementationOnce(async()=>{
   expect(JSON.parse(storage.get("cpi_windows_native_agent_attempted_v1")??"{}")["fixture-job"]).toBeTypeOf("number");
   return {spoolJobId:"fixture-spool"};
  });
  let claims=0;
  mount(async body=>{
   if(body.action==="claim"){claims++;return reply({jobs:claims<=2?[job]:[]});}
   if(body.action==="ack")return reply({status:"printed"});
   return reply({status:"failed"});
  });
  await tick(1);await tick(350);
  expect(mocks.spool).toHaveBeenCalledTimes(1);
  expect(requests.filter(x=>x.action==="ack")).toHaveLength(1);
  expect(requests.filter(x=>x.action==="fail")).toEqual([expect.objectContaining({job_id:"fixture-job",error_code:"windows_duplicate_prevented"})]);
 });
});
