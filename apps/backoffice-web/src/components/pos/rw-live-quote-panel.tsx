"use client";
import {useState,useRef,useSyncExternalStore} from "react";
import {parseLiveRwQuote,type LiveRwRule} from "@/lib/retail-wholesale/live-checkout";
import {parseRwObservedStatus,type RwObservedStatus,parseRwReconciliationRequest,rwAtomicRecoveryReleaseAllowed,parseRwAtomicStatus,type RwAtomicStatus,parseRwAckInput} from "@/lib/retail-wholesale/live-reconciliation";
import {priceMinor} from "@/lib/retail-wholesale/sales-preview";
import {rwCashWriteReleaseAllowed,parseRwLiveCashIntent} from "@/lib/retail-wholesale/live-cash-contract";
import {RW_CASH_RECOVERY_KEY,RW_CASH_RECOVERY_LOCK,decodeRwCashJournal,readRwCashJournal,readRwCashGeneration,beginRwCash,submitRwCash,clearRwCashAfterServerAck} from "@/lib/retail-wholesale/checkout-recovery";
const endpoint="/api/pos/rw-checkout/live";
const money=(n:number)=>(n/100).toFixed(2);
const EVENT="rw-cash-journal-change",UNAVAILABLE="!unavailable",LOADING="!loading";
function snapshot(){try{return localStorage.getItem(RW_CASH_RECOVERY_KEY);}catch{return UNAVAILABLE;}}
function subscribe(fn:()=>void){window.addEventListener("storage",fn);window.addEventListener(EVENT,fn);return()=>{window.removeEventListener("storage",fn);window.removeEventListener(EVENT,fn);};}
const serverSnapshot=()=>LOADING;
type Line=ReturnType<typeof parseLiveRwQuote>["lines"][number];
type CartLine=Line&{name:string;sku:string};
type Quote={generation:string|null;total:number;vat:number;vatDisabled:boolean;policyId:string;policyRevision:string;input:ReturnType<typeof parseLiveRwQuote>};
const units={piece:"ชิ้น",pack:"แพ็ก",carton:"ลัง"} as const;
export function RwLiveQuotePanel({scopeKey,cashEnabled,exclusive=false}:{scopeKey:string;cashEnabled:boolean;exclusive?:boolean}){
 const [sku,setSku]=useState(""),[qty,setQty]=useState("1"),[unit,setUnit]=useState<Line["unit"]>("piece"),[mode,setMode]=useState<"retail"|"wholesale">("retail"),[cart,setCart]=useState<CartLine[]>([]),[quoted,setQuoted]=useState<Quote|null>(null),[received,setReceived]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const [lookup,setLookup]=useState(""),[observed,setObserved]=useState<RwObservedStatus|null>(null),[recent,setRecent]=useState<{requestId:string;createdAt:string}[]>([]);
 const [atomic,setAtomic]=useState<RwAtomicStatus|null>(null);
 const running=useRef(false);
 const raw=useSyncExternalStore(subscribe,snapshot,serverSnapshot);
 let journal:ReturnType<typeof decodeRwCashJournal>=null,storageError=false;
 try{if(raw===UNAVAILABLE||raw===LOADING)storageError=true;else journal=decodeRwCashJournal(raw);}catch{storageError=true;}
 const activeJournal=journal;
 const otherScope=activeJournal!==null&&activeJournal.scopeKey!==scopeKey;
 const atomicEnabled=rwAtomicRecoveryReleaseAllowed();
 const enabled=cashEnabled&&rwCashWriteReleaseAllowed()&&atomicEnabled;
 const blocked=busy||storageError||journal!==null;
 const receivedMinor=priceMinor(received);
 function invalidate(){setQuoted(null);setError("");}
 async function run(fn:()=>Promise<void>){
  if(running.current)return;running.current=true;setBusy(true);setError("");
  try{await fn();}catch(e){setError(e instanceof Error?e.message:"RW_LIVE_RESULT_UNKNOWN");}finally{running.current=false;setBusy(false);window.dispatchEvent(new Event(EVENT));}
 }
 async function request(view:string,body?:unknown){
  const res=await fetch(endpoint+"?"+view,{method:body===undefined?"GET":"POST",headers:{"x-rw-scope":scopeKey,...(body===undefined?{}:{"Content-Type":"application/json"})},cache:"no-store",signal:AbortSignal.timeout(25000),...(body===undefined?{}:{body:JSON.stringify(body)})});
  const j=await res.json();
  if(!res.ok||j.error!==null||!j.data)throw new Error(j.error?.code??"RW_LIVE_RESULT_UNKNOWN");
  return j.data;
 }
 async function locked(fn:()=>Promise<void>){
  if(!navigator.locks)throw new Error("RW_CASH_WEB_LOCK_REQUIRED");
  await navigator.locks.request(RW_CASH_RECOVERY_LOCK,{ifAvailable:true},async lock=>{if(!lock)throw new Error("RW_CASH_RECOVERY_BUSY");await fn();});
 }
 function add(){void run(async()=>{
  if(readRwCashJournal(localStorage))throw new Error("RW_CASH_RECOVERY_PENDING");
  const rule=await request("view=product&sku="+encodeURIComponent(sku.trim())) as LiveRwRule;
  const existing=cart.find(l=>l.productId===rule.id);
  if(existing&&(existing.unit!==unit||existing.revision!==rule.revision))throw new Error("RW_LIVE_REMOVE_AND_READD_PRODUCT");
  const line={productId:rule.id,revision:rule.revision,unit,quantity:Number(qty)+(existing?.quantity??0)};
  if((unit==="pack"&&!rule.pack)||(unit==="carton"&&!rule.carton))throw new Error("RW_LIVE_UNIT_UNAVAILABLE");
  const next=[...cart.filter(l=>l.productId!==rule.id),{...line,name:rule.name,sku:rule.sku}];
  parseLiveRwQuote({priceMode:mode,lines:next.map(({productId,revision,unit,quantity})=>({productId,revision,unit,quantity}))});
  setCart(next);setSku("");setQty("1");invalidate();
 });}
 function quote(){void run(async()=>{
  if(readRwCashJournal(localStorage))throw new Error("RW_CASH_RECOVERY_PENDING");
  setQuoted(null);
  const generation=readRwCashGeneration(localStorage);
  const input=parseLiveRwQuote({priceMode:mode,lines:cart.map(({productId,revision,unit,quantity})=>({productId,revision,unit,quantity}))});
  const q=await request("view=quote",input);
  if(q.readOnly!==true||q.checkoutEnabled!==false||q.stockReserved!==false||!Number.isSafeInteger(q.fiscal?.grandTotalMinor)||q.fiscal.grandTotalMinor<1||!Number.isSafeInteger(q.fiscal?.vatMinor)||q.fiscal.vatMinor<0||typeof q.policyId!=="string"||typeof q.policyRevision!=="string"||!Number.isFinite(Date.parse(q.policyRevision)))throw new Error("RW_LIVE_QUOTE_UNAVAILABLE");
  if(readRwCashJournal(localStorage)||readRwCashGeneration(localStorage)!==generation)throw new Error("RW_CASH_REQUOTE_REQUIRED");
  setQuoted({generation,input,total:q.fiscal.grandTotalMinor,vat:q.fiscal.vatMinor,vatDisabled:q.fiscal.vat?.mode==="disabled"&&q.fiscal.vatMinor===0,policyId:q.policyId,policyRevision:q.policyRevision});
 });}
 function cash(){void run(()=>locked(async()=>{
  if(!enabled||!quoted||!quoted.vatDisabled||receivedMinor===null||receivedMinor<quoted.total)throw new Error("RW_CHECKOUT_NOT_RELEASED_OR_INVALID");
  const intent=parseRwLiveCashIntent({...quoted.input,requestId:crypto.randomUUID(),expectedMinor:quoted.total,receivedMinor,policyId:quoted.policyId,policyRevision:quoted.policyRevision});
  beginRwCash(localStorage,scopeKey,intent,enabled,quoted.generation);
  // POST only after verified durable write and while the origin lock is held.
  await submitRwCash(localStorage,scopeKey,enabled,i=>request("view=cash",i));
  setCart([]);setQuoted(null);setReceived("");
 }));}
 function retry(){void run(()=>locked(async()=>{
  await submitRwCash(localStorage,scopeKey,enabled,i=>request("view=cash",i));
  setCart([]);setQuoted(null);setReceived("");
 }));}
 function reconcile(requestId:string){void run(async()=>{
  setObserved(null);setAtomic(null);
  const input=parseRwReconciliationRequest({requestId:requestId.trim()});
  if(atomicEnabled)setAtomic(parseRwAtomicStatus(await request("view=atomic",input),input.requestId));
  else setObserved(parseRwObservedStatus(await request("view=reconcile",input),input.requestId));
 });}
 function loadRecent(){void run(async()=>{
  const r=await request(atomicEnabled?"view=pending":"view=recent");
  if(r.readOnly!==true||!Array.isArray(r.items)||r.items.length>20)throw new Error("RW_RECONCILE_UNKNOWN");
  setRecent(r.items.map((x:{requestId:unknown;createdAt:unknown})=>({requestId:parseRwReconciliationRequest({requestId:x.requestId}).requestId,createdAt:typeof x.createdAt==="string"?x.createdAt:""})));
 });}
 function ack(){void run(()=>locked(async()=>{
  if(!atomicEnabled||!atomic||atomic.status!=="snapshot_paid")throw new Error("RW_ACK_NOT_CONFIRMED");
  const input=parseRwAckInput({requestId:atomic.requestId,orderId:atomic.orderId,paidMinor:atomic.paidMinor,receivedMinor:atomic.receivedMinor,changeMinor:atomic.changeMinor});
  const local=readRwCashJournal(localStorage);
  if(local&&(local.intent.requestId!==input.requestId||local.intent.expectedMinor!==input.paidMinor||local.intent.receivedMinor!==input.receivedMinor||(local.result&&local.result.orderId!==input.orderId)))throw new Error("RW_CASH_RECOVERY_CONFLICT");
  const result=clearRwCashAfterServerAck(localStorage,input,await request("view=ack",input));
  setAtomic(result);setQuoted(null);setCart([]);setReceived("");setRecent([]);
 }));}
 return <details open={exclusive?true:undefined} className={exclusive?"h-full w-full overflow-auto rounded border bg-white p-4 text-sm text-slate-900":"absolute right-3 top-3 z-30 max-h-[80vh] w-96 max-w-[95vw] overflow-auto rounded border bg-white p-3 text-sm text-slate-900 shadow"}>
  <summary className="cursor-pointer font-semibold">RW ตะกร้าค้าปลีก / ค้าส่ง</summary>
  {!enabled&&<p className="my-2 text-xs text-amber-800">ตรวจราคาได้เท่านั้น — ยังไม่เปิดรับเงินจริง ไม่ตัดสต๊อก ไม่พิมพ์ใบเสร็จ</p>}
  {storageError&&<p role="alert">ตรวจสอบที่เก็บธุรกรรมไม่ได้ — ระงับการใช้งาน</p>}
  {otherScope&&<p role="alert">มีธุรกรรมค้างจาก Session อื่น ห้ามเริ่มใหม่หรือส่งซ้ำ ให้ผู้ดูแลตรวจสอบ</p>}
  {activeJournal&&!otherScope&&<div className="my-2 rounded border p-2">
   <p>Request ID: {activeJournal.intent.requestId}</p>
   <p>ยอด {money(activeJournal.intent.expectedMinor)} บาท</p>
   {activeJournal.result?<><p role="status">ยืนยันแล้ว: {activeJournal.result.orderId} · ทอน {money(activeJournal.result.changeMinor)} บาท</p><button disabled={busy} onClick={()=>reconcile(activeJournal.intent.requestId)}>ตรวจสอบก่อนรับทราบผล</button></>:<><p role="alert">ยังไม่ทราบผล ห้ามรับเงินหรือสร้างรายการซ้ำ</p><button disabled={!enabled||busy} onClick={retry}>ตรวจผลด้วยคำขอเดิม</button></>}
  </div>}
  <section className="my-2 grid gap-2 rounded border p-2">
   <h3 className="font-semibold">ตรวจสอบธุรกรรมจาก Server (อ่านอย่างเดียว)</h3>
   <p className="text-xs">เฉพาะผู้ใช้งานและเครื่องเดิมในสาขานี้ แม้เปลี่ยน Session ไม่ส่งคำสั่งรับเงิน ไม่ล้างรายการค้าง</p>
   <label>Request ID <input className="w-full rounded border p-1" maxLength={36} value={lookup} onChange={e=>{setLookup(e.target.value);setObserved(null);setAtomic(null);}}/></label>
   <button disabled={busy||!lookup.trim()} onClick={()=>reconcile(lookup)}>ตรวจสอบสถานะ</button>
   {activeJournal&&<button disabled={busy} onClick={()=>reconcile(activeJournal.intent.requestId)}>ตรวจสอบรายการค้างจาก Server</button>}
   <button disabled={busy} onClick={loadRecent}>{atomicEnabled?"ค้นหา Intent ที่ยังไม่ได้ปิด":"ค้นหารายการล่าสุด 20 รายการ"}</button>
   <ul>{recent.map(x=><li key={x.requestId}><button disabled={busy} className="break-all text-left underline" onClick={()=>{setLookup(x.requestId);reconcile(x.requestId);}}>{x.createdAt} · {x.requestId}</button></li>)}</ul>
   {atomic&&<div role="status" className="break-all">
    {atomic.status==="snapshot_paid"?<><p>พบยอดชำระ {money(atomic.paidMinor)} บาท · Order {atomic.orderId}</p><button disabled={busy||!atomicEnabled} onClick={ack}>ยืนยันรับทราบและปิด Intent</button></>:atomic.status==="acknowledged_paid"?"บันทึกรับทราบผลแล้ว":atomic.status==="registered_unknown"?"มี Intent ค้าง — ห้ามรับเงินซ้ำ":"ยังยืนยันผลไม่ได้ ต้องตรวจสอบ"}
   </div>}
   {observed&&<div role="status" className="break-all">
    {observed.status==="observed_paid"?<>พบหลักฐานชำระ {money(observed.paidMinor!)} บาท · Order {observed.orderId} — ต้องตรวจรับก่อนปิดรายการค้าง</>:observed.status==="review_required"?"ข้อมูลไม่สอดคล้อง ต้องให้ผู้ดูแลตรวจสอบ":"ไม่พบหลักฐานที่ตรวจสอบได้ — ไม่ได้แปลว่ารายการล้มเหลว"}
   </div>}
  </section>
  <form className="grid gap-2" onSubmit={e=>{e.preventDefault();add();}}>
   <fieldset disabled={blocked} className="grid gap-2">
    <label>SKU <input className="w-full rounded border p-1" required maxLength={100} value={sku} onChange={e=>setSku(e.target.value)}/></label>
    <label>จำนวน <input className="w-full rounded border p-1" required type="number" min="1" max="999999999" step="1" value={qty} onChange={e=>setQty(e.target.value)}/></label>
    <label>หน่วย <select className="rounded border p-1" value={unit} onChange={e=>setUnit(e.target.value as Line["unit"])}><option value="piece">ชิ้น</option><option value="pack">แพ็ก</option><option value="carton">ลัง</option></select></label>
    <button type="submit" className="rounded bg-blue-700 px-2 py-1 text-white disabled:opacity-50">เพิ่มสินค้า</button>
   </fieldset>
  </form>
  <fieldset disabled={blocked} className="mt-2 grid gap-2">
   <label>ราคา <select className="rounded border p-1" value={mode} onChange={e=>{setMode(e.target.value as typeof mode);invalidate();}}><option value="retail">ปลีก</option><option value="wholesale">ส่ง</option></select></label>
   <ul className="divide-y">{cart.map(l=><li key={l.productId} className="flex justify-between gap-2 py-1"><span>{l.name} · {l.quantity} {units[l.unit]}</span><button onClick={()=>{setCart(cart.filter(x=>x.productId!==l.productId));invalidate();}}>ลบ</button></li>)}</ul>
   <button disabled={!cart.length} onClick={quote} className="rounded border p-1">ตรวจราคาตะกร้า</button>
   {quoted&&<><p role="status">ยอด {money(quoted.total)} บาท · VAT {money(quoted.vat)} บาท</p>
    {!quoted.vatDisabled&&<p className="text-amber-800">Cash Writer รอบนี้รองรับนโยบายไม่คิด VAT เท่านั้น</p>}
    <label>รับเงินสด <input disabled={!enabled||!quoted.vatDisabled} inputMode="decimal" className="w-full rounded border p-1" value={received} onChange={e=>setReceived(e.target.value)}/></label>
    {receivedMinor!==null&&receivedMinor>=quoted.total&&<p>เงินทอน {money(receivedMinor-quoted.total)} บาท</p>}
    <button disabled={!enabled||!quoted.vatDisabled||receivedMinor===null||receivedMinor<quoted.total} onClick={cash} className="rounded bg-green-700 p-2 text-white disabled:opacity-50">ยืนยันรับเงินสด</button></>}
  </fieldset>
  {busy&&<p role="status">กำลังตรวจสอบ…</p>}
  {error&&<p role="alert" className="mt-2 text-red-800">{error}</p>}
 </details>;
}
