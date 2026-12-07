import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {PosCustomerDisplayV2Publisher} from "../../src/components/pos/pos-customer-display-v2-publisher";
import {PosCustomerDisplayV2PaymentObserver} from "../../src/components/pos/pos-customer-display-v2-payment-observer";
import {PosCustomerDisplayV2Screen} from "../../src/components/pos/pos-customer-display-v2-screen";
import {buildCoreDisplaySaleState,CUSTOMER_DISPLAY_V2_ENABLED_KEY,CUSTOMER_DISPLAY_V2_SALE_STATE_EVENT,CUSTOMER_DISPLAY_V2_PAYMENT_EVENT, type CustomerDisplayV2Payload} from "../../src/lib/customer-display-v2";

// Run the real component effects and event handlers against a deterministic
// browser adapter. No physical monitor, real DOM engine or live API is used.
const hooks=vi.hoisted(()=>({cleanups:[] as (()=>void)[]}));
vi.mock("react",async(importOriginal)=>{
 const actual=await importOriginal<typeof import("react")>();
 return {...actual,useRef:(value:unknown)=>({current:value}),useEffect:(effect:()=>void|(()=>void))=>{const cleanup=effect();if(typeof cleanup==="function")hooks.cleanups.push(cleanup);}};
});
const now=1_800_000_000_000;
const A={product_id:"a",name:"Table A item",quantity:1,price:50};
const B={product_id:"b",name:"Table B item",quantity:2,price:100};
const bill={order_no:"B-02",items:[B],total_amount:185,discount_amount:15};
const base={cart:[A],orderNo:"A-01",pricing:{subtotal_amount:50,discount_amount:0,total_amount:50},review:null,cash:null,transfer:null,receipt:null,receiptSaved:false,tableUnavailable:false,cashReceived:200,qrUrl:null};
type Input=Parameters<typeof buildCoreDisplaySaleState>[0];
class DetailEvent extends Event{
 detail:unknown;
 constructor(type:string,init:{detail:unknown}){super(type);this.detail=init.detail;}
}
let win:EventTarget;
let storage:Map<string,string>;
let nodes:Map<string,unknown>;
let observers:(()=>void)[];
let payloads:CustomerDisplayV2Payload[];
let paymentEvents:number;
let failNext:boolean;
function snapshot(overrides:Partial<Input>={}) {
 return buildCoreDisplaySaleState({...base,...overrides,nowIso:new Date(Date.now()).toISOString()});
}
function emit(detail:unknown){win.dispatchEvent(new DetailEvent(CUSTOMER_DISPLAY_V2_SALE_STATE_EVENT,{detail}));}
function mutate(){for(const notify of observers)notify();}
async function tick(ms=1){await vi.advanceTimersByTimeAsync(ms);}
function latest(){const p=payloads.at(-1);if(!p)throw new Error("No published payload");return p;}
function screen(){return renderToStaticMarkup(createElement(PosCustomerDisplayV2Screen,{lang:"th",state:latest()}));}
function transferDom(amount:string,qr:string){
 return {querySelector:(selector:string)=>selector.startsWith("img")?{src:qr,currentSrc:qr}:{textContent:amount}};
}
beforeEach(()=>{
 vi.useFakeTimers();vi.setSystemTime(now);
 storage=new Map([[CUSTOMER_DISPLAY_V2_ENABLED_KEY,"1"],["pos_sales_snapshot_v001",JSON.stringify({tenant_id:"tenant-b",branch_id:"branch-b",branch_name:"Test branch",store_profile:{display_name:"Test shop",logo_url:"https://example.com/shop.png"},device_policy:{id:"dev-b",code:"POS-B"}})]]);
 nodes=new Map();observers=[];payloads=[];paymentEvents=0;failNext=false;win=new EventTarget();
 win.addEventListener(CUSTOMER_DISPLAY_V2_PAYMENT_EVENT,()=>{paymentEvents++;});
 Object.assign(win,{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>{storage.set(k,v);},removeItem:(k:string)=>{storage.delete(k);}},setTimeout,clearTimeout,setInterval,clearInterval});
 vi.stubGlobal("window",win);
 vi.stubGlobal("document",Object.assign(new EventTarget(),{body:{},cookie:"",querySelector:(s:string)=>nodes.get(s)??null}));
 vi.stubGlobal("CustomEvent",DetailEvent);
 vi.stubGlobal("MutationObserver",class{
  private callback:()=>void;
  constructor(cb:(records:unknown[])=>void){this.callback=()=>cb([]);}
  observe(){observers.push(this.callback);}
  disconnect(){observers=observers.filter(cb=>cb!==this.callback);}
 });
 vi.stubGlobal("BroadcastChannel",undefined);
 vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
  expect(url).toBe("/api/pos/customer-display/v2/publish");
  const body=JSON.parse(String(init.body));
  expect(body.source_scope).toEqual({tenant_id:"tenant-b",branch_id:"branch-b",device_id:"dev-b",device_code:"POS-B"});
  const payload=body.payload as CustomerDisplayV2Payload;
  payloads.push(payload);
  if(failNext){failNext=false;return {ok:false,status:503};}
  return {ok:true,json:async()=>({data:{channel:"pos-dev-b-display"}})};
 }));
});
afterEach(()=>{
 for(const clean of hooks.cleanups.splice(0).reverse())clean();
 vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals();
});
function mount(){PosCustomerDisplayV2Publisher();PosCustomerDisplayV2PaymentObserver();}
describe("CORE display event integration (simulated browser)",()=>{
 it("renders the selected table, not a stale cart, through publisher and screen",async()=>{
  mount();emit(snapshot({review:bill}));await tick();
  expect(latest()).toMatchObject({phase:"cart",order_no:"B-02",items:[B],total_amount:185,device_code:"POS-B"});
  expect(screen()).toContain("Table B item");expect(screen()).not.toContain("Table A item");
  emit(snapshot({tableUnavailable:true}));await tick();
  expect(latest()).toMatchObject({phase:"idle",order_no:null,items:[],total_amount:0,payment_qr_url:null});
 });
 it("ignores conflicting real payment-observer emissions during explicit CORE checkout",async()=>{
  mount();emit(snapshot({cash:bill}));await tick();
  nodes.set(".posui-payment-modal--transfer-qr-only",transferDom("999.00","/stale-qr.png"));
  mutate();await tick();
  expect(paymentEvents).toBeGreaterThan(0);
  expect(latest()).toMatchObject({phase:"cash",order_no:"B-02",total_amount:185,cash_received:200,change_amount:15,payment_qr_url:null});
  expect(screen()).not.toContain("/stale-qr.png");
  emit(snapshot({transfer:bill,qrUrl:"/actual-qr.png"}));await tick();
  expect(latest()).toMatchObject({phase:"qr",order_no:"B-02",total_amount:185,payment_qr_url:"/actual-qr.png"});
  expect(screen()).toContain("/actual-qr.png");
  emit(snapshot());await tick();
  expect(latest()).toMatchObject({phase:"cart",order_no:"A-01",payment_qr_url:null});
 });
 it("only publishes paid after commit and resets even if the receipt remains open",async()=>{
  mount();const receipt={...bill,payment_method:"cash" as const,cash_received:200,change_amount:15};
  emit(snapshot({receipt}));await tick();
  expect(latest().phase).not.toBe("paid");
  emit(snapshot({receipt,receiptSaved:true}));await tick();
  expect(latest()).toMatchObject({phase:"paid",order_no:"B-02",total_amount:185,change_amount:15});
  await tick(250);
  emit(snapshot({receipt,receiptSaved:true}));await tick(300);
  expect(latest()).toMatchObject({phase:"idle",items:[],total_amount:0,order_no:null,payment_qr_url:null});
  emit(snapshot());await tick();
  expect(latest()).toMatchObject({phase:"cart",order_no:"A-01"});
 });
 it("preserves the legacy observer path for non-CORE snapshots",async()=>{
  mount();emit({cart:[A],orderNo:"A-01",paymentOpen:true});await tick();
  nodes.set(".posui-payment-modal--transfer-qr-only",transferDom("50.00","/legacy-qr.png"));
  mutate();await tick();
  expect(latest()).toMatchObject({phase:"qr",total_amount:50,payment_qr_url:"/legacy-qr.png"});
  emit({cart:[],orderNo:null,paymentOpen:false});await tick();
  expect(latest()).toMatchObject({phase:"idle",payment_qr_url:null});
 });
 it("uses the terminal-specific system logo and never publishes an incomplete source scope",async()=>{
  document.cookie="cpipos_cd_branding_tenant-b.branch-b.dev-b=system";
  mount();emit(snapshot({tableUnavailable:true}));await tick();
  expect(latest()).toMatchObject({phase:"idle",store_logo_url:null});
  expect(screen()).toContain("cpipos-symbol-transparent.png");
  document.cookie="cpipos_cd_branding_tenant-b.branch-b.dev-b=store";
  await tick(600);
  expect(latest().store_logo_url).toBe("https://example.com/shop.png");
 });
 it("fails closed when a cached snapshot lacks source scope",async()=>{
  storage.set("pos_sales_snapshot_v001",JSON.stringify({branch_name:"Old branch",device_policy:{id:"dev-b",code:"POS-B"}}));
  mount();emit(snapshot());await tick(600);
  expect(payloads).toHaveLength(0);
 });
 it("keeps single-display observer suppression and ordinary unpaired browser gating",async()=>{
  storage.delete(CUSTOMER_DISPLAY_V2_ENABLED_KEY);
  mount();emit(snapshot({cash:bill}));await tick(1000);
  expect(payloads).toHaveLength(0);
 });
 it("does not replay the failed previous table after switching during retry backoff",async()=>{
  mount();failNext=true;emit(snapshot({transfer:bill,qrUrl:"/old.png"}));await tick();
  emit(snapshot());await tick(1500);
  expect(latest()).toMatchObject({phase:"cart",order_no:"A-01",payment_qr_url:null});
  const firstNew=payloads.findIndex(p=>p.order_no==="A-01");
  expect(firstNew).toBeGreaterThan(0);
  expect(payloads.slice(firstNew).every(p=>p.order_no!=="B-02")).toBe(true);
 });
});
