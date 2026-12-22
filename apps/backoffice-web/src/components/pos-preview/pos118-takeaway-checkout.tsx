"use client";

import {useEffect,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {Pos118ManagerRefund} from "./pos118-manager-refund";
import {Pos118UnpaidRecovery} from "./pos118-unpaid-recovery";
import {Pos118CashierMenuPicker} from "./pos118-cashier-menu-picker";
import {cashConfirmation,fixedLine,newCash,newCreate,newReplacement,onCreated,parseRecovery,parseVoided,quoteLine,readCashInput,type AvailableTable,type CartLine,type Pending,type Product,type Recovery} from "@/lib/pos118/checkout-contract";

const fmt=(satang:number)=>(satang/100).toFixed(2);
type Picker={product:Product;kind:"regular"|"special";quantity:number;replaceId?:string};
type Receipt=ReturnType<typeof cashConfirmation>;
/** Dedicated candidate cashier. No other POS controllers are mounted alongside it.
 * Only an explicitly enabled, server-authorized POS118 page may mount this component.
 * The first-table candidate remains separately gated; transfer, kitchen edits
 * and physical printer acceptance are not released here. */
export function Pos118TakeawayCheckout({products,recoveryKey,canRevise,canRefund,canRecover,dineInCandidate,tables}:{products:Product[];recoveryKey:string;canRevise:boolean;canRefund:boolean;canRecover:boolean;dineInCandidate:boolean;tables:AvailableTable[]}){
 const router=useRouter();
 const [tableId,setTableId]=useState("");
 const [editing,setEditing]=useState(false);
 const [cancelPrompt,setCancelPrompt]=useState(false);
 const [voidConfirmed,setVoidConfirmed]=useState(false);
 const [cart,setCart]=useState<CartLine[]>([]);
 const [staleIds,setStaleIds]=useState<string[]>([]);
 const [picker,setPicker]=useState<Picker|null>(null);
 const [recovery,setRecovery]=useState<Recovery|null>(null);
 const [hydrated,setHydrated]=useState(false);
 const [blocked,setBlocked]=useState(false);
 const [busy,setBusy]=useState(false);
 const [received,setReceived]=useState("");
 const [receipt,setReceipt]=useState<Receipt|null>(null);
 const [error,setError]=useState("");
 const inFlight=useRef(false);
 const storageKey="pos118-checkout-v1:"+recoveryKey;
 useEffect(()=>{
  try{const raw=sessionStorage.getItem(storageKey);if(raw)setRecovery(parseRecovery(JSON.parse(raw)));}
  catch{setBlocked(true);setError("อ่านบิลที่ค้างไม่ได้ กรุณาตรวจสอบประวัติและติดต่อผู้จัดการ");}
  setHydrated(true);
 },[storageKey]);
 function loadEditCart(lines:CartLine["line"][]){
  const stale=lines.map(l=>({local_id:crypto.randomUUID(),name:products.find(p=>p.id===l.product_id)?.name??"เมนูเดิมที่ไม่พบ",choice_labels:[],line:l}));
  setCart(stale);setStaleIds(stale.map(l=>l.local_id));setPicker(null);
 }
 function save(state:Recovery){
  // Persist the same immutable request before any network write, including
  // before a retry. Failure to persist blocks the operation.
  sessionStorage.setItem(storageKey,JSON.stringify(state));setRecovery(state);
 }
 async function execute(pending:Pending){
  if(inFlight.current||blocked||!hydrated)return;
  inFlight.current=true;setBusy(true);setError("");
  const controller=new AbortController();
  const timer=window.setTimeout(()=>controller.abort(),15000);
  try{
   save(pending);
   const r=await fetch("/api/pos/pos118-checkout",{method:"POST",credentials:"same-origin",cache:"no-store",
    headers:{"Content-Type":"application/json","X-POS118-Recovery-Key":recoveryKey},body:JSON.stringify(pending.request),signal:controller.signal});
   const body=await r.json();
   if(pending.kind==="create"&&((r.status===409&&body?.error?.code==="pos118_create_requote")||(r.status===409&&body?.error?.code==="pos118_create_table_unavailable"))){
    // Explicit SQL rollback evidence, not a network failure. Rebuild the cart
    // even after a reload, force a fresh quote of each line before new UUID.
    const stale=pending.request.lines.map(l=>({local_id:crypto.randomUUID(),
     name:products.find(p=>p.id===l.product_id)?.name??"เมนูเดิมที่ไม่พบ",choice_labels:[],line:l}));
    setTableId(pending.request.order_type==="dine_in"?pending.request.table_id:"");
    sessionStorage.removeItem(storageKey);setRecovery(null);setCart(stale);setStaleIds(stale.map(l=>l.local_id));
    setError(body.error.code==="pos118_create_table_unavailable"?"โต๊ะไม่ว่างหรือยังไม่ได้ตั้งทางส่งครัว กรุณาตรวจสอบโต๊ะและเลือกแต่ละรายการใหม่":"ราคา สูตร หรือสต๊อกเปลี่ยน กรุณาตรวจสอบและเลือกแต่ละรายการใหม่");router.refresh();return;
   }
   if(pending.kind==="replace"&&r.status===409&&body?.error?.code==="pos118_replace_requote"){
    save(pending.original);loadEditCart(pending.request.lines);setEditing(true);
    setError("การแก้บิลไม่สำเร็จ บิลเดิมยังอยู่ กรุณาตรวจแต่ละรายการใหม่");router.refresh();return;
   }
   if(pending.kind==="create"&&r.status===409&&body?.error?.code==="pos118_dine_in_recovery_pending"){
    setError("ยังไม่พบผลบิลเดิมและปิดการสร้างบิลทานที่ร้านชั่วคราว กรุณาตรวจสอบคำขอเดิม ห้ามสร้างบิลซ้ำ");return;
   }
   if(pending.kind==="cash"&&r.status===409&&body?.error?.code==="pos118_kitchen_not_ready"){
    // Keep the same immutable tender, including the actual cash received.
    // Never solicit a second cash payment; retry only after kitchen is ready.
    setError("ครัวยังไม่พร้อม บิลเดิมยังไม่บันทึกชำระ ห้ามรับเงินซ้ำ ตรวจเงินที่รับจริงแล้วตรวจสอบคำขอเดิมเมื่อครัวพร้อม");return;
   }
   if(!r.ok||body?.error!==null)throw Error("unconfirmed");
   if(pending.kind==="create"||pending.kind==="replace"){
    const next=onCreated(body.data,pending.request);save(next);setEditing(false);setCart([]);setStaleIds([]);
    if(next.kind==="ready")setReceived(fmt(next.total_satang));
   }else if(pending.kind==="void"){
    parseVoided(body.data,pending.request);save({kind:"voided",request:pending.request});
    setVoidConfirmed(true);setCancelPrompt(false);setCart([]);setReceived("");
   }else{
    const confirmed=cashConfirmation(body.data,pending.request);
    save({kind:"confirmed",request:pending.request});
    setReceipt(confirmed);setCart([]);setReceived("");
   }
  }catch{
   setError("ยังยืนยันผลไม่ได้ ห้ามสร้างบิลใหม่หรือรับเงินซ้ำ ตรวจประวัติ หรือส่งคำขอเดิมอีกครั้ง");
  }finally{window.clearTimeout(timer);inFlight.current=false;setBusy(false);}
 }
 function startNew(){
  if(recovery?.kind!=="confirmed"||!receipt||busy||inFlight.current||blocked)return;
  try{sessionStorage.removeItem(storageKey);setRecovery(null);setTableId("");setReceipt(null);setError("");}
  catch{setBlocked(true);setError("ล้างสถานะไม่ได้ กรุณาตรวจสอบประวัติก่อน");}
 }
 function startAfterVoid(){
  if(recovery?.kind!=="voided"||!voidConfirmed||busy||inFlight.current||blocked)return;
  try{sessionStorage.removeItem(storageKey);setRecovery(null);setTableId("");setVoidConfirmed(false);setError("");}
  catch{setBlocked(true);setError("ล้างสถานะไม่ได้ กรุณาตรวจสอบประวัติก่อน");}
 }
 function add(line:CartLine){
  if((recovery&&!(editing&&canRevise&&recovery.kind==="ready"))||busy||blocked||!hydrated||(!picker?.replaceId&&cart.length>=100))return;
  const replaceId=picker?.replaceId;
  if(replaceId){
    setCart(current=>current.map(l=>l.local_id===replaceId?{...line,local_id:replaceId}:l));
    setStaleIds(ids=>ids.filter(id=>id!==replaceId));
  }else setCart(current=>current.length<100?[...current,line]:current);
  setPicker(null);
 }
 const orderType=tableId?"dine_in":"takeaway";
 const tableValid=!tableId||(dineInCandidate&&tables.some(t=>t.id===tableId));
 const total=cart.reduce((a,l)=>a+l.line.quantity*l.line.selection.expected_unit_satang,0);
 let cash:number|null=null;
 try{cash=readCashInput(received);}catch{/* invalid until explicit tender */}
 return <section className="mx-auto max-w-5xl space-y-4 p-4" aria-label="แคชเชียร์ POS-118">
  <h1 className="text-xl font-semibold">ฮั้ว สาขา 002 · {dineInCandidate?"แคชเชียร์":"ขายกลับบ้าน"}</h1>
  {error&&<p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}
  {!hydrated&&<p role="status">กำลังตรวจสอบบิลค้าง...</p>}
  {!blocked&&hydrated&&(!recovery||(editing&&canRevise&&recovery.kind==="ready"))&&<>
   {editing&&recovery?.kind==="ready"&&<div className="rounded border p-3">
    <p>แก้ไขบิลที่ยังไม่ชำระ · ยอดเดิม {fmt(recovery.total_satang)} บาท</p>
    <button type="button" disabled={busy} onClick={()=>{setEditing(false);setCart([]);setStaleIds([]);setPicker(null);}}>กลับไปชำระบิลเดิม</button>
   </div>}
   {!editing&&(dineInCandidate||tableId)&&<label className="block rounded border p-3">ประเภทออเดอร์ / โต๊ะ
    <select aria-label="ประเภทออเดอร์ / โต๊ะ" value={tableId} disabled={busy||!!picker||(cart.length>0&&staleIds.length!==cart.length)} onChange={e=>{setTableId(e.target.value);setStaleIds(cart.map(l=>l.local_id));}}>
     <option value="">กลับบ้าน</option>
     {dineInCandidate&&tables.map(t=><option key={t.id} value={t.id}>ทานที่ร้าน · {t.label}</option>)}
     {tableId&&!tableValid&&<option value={tableId} disabled>โต๊ะเดิมไม่พร้อมใช้งาน</option>}
    </select>
   </label>}
   <div className="grid grid-cols-2 gap-2 md:grid-cols-3" aria-label="เมนูอาหาร">
    {products.map(p=><button type="button" key={p.id} disabled={busy||!tableValid||cart.length>=100} className="rounded border p-3 text-left" onClick={()=>setPicker({product:p,kind:"regular",quantity:1})}>
     <strong>{p.name}</strong><span className="block">{fmt(p.regular_satang)} บาท</span>
    </button>)}
   </div>
   {picker&&<div role="dialog" aria-label={picker.product.name} className="rounded border p-4">
    <h2 className="font-semibold">{picker.product.name}</h2>
    <label>จำนวน <input type="number" min={1} max={999} value={picker.quantity} onChange={e=>{const n=Number(e.target.value);if(Number.isSafeInteger(n)&&n>=1&&n<=999)setPicker({...picker,quantity:n});}}/></label>
    {picker.product.special_satang!==null&&<label>ราคา <select value={picker.kind} onChange={e=>setPicker({...picker,kind:e.target.value==="special"?"special":"regular"})}><option value="regular">ธรรมดา</option><option value="special">พิเศษ</option></select></label>}
    <Pos118CashierMenuPicker product_id={picker.product.id} order_type={orderType} price_kind={picker.kind} quantity={picker.quantity}
      onCancel={()=>setPicker(null)} onQuote={q=>{try{add(quoteLine(picker.product,q,crypto.randomUUID(),orderType));}catch{setError("ตรวจสอบรายการไม่ได้");}}}
      onUnconfigured={()=>{try{add(fixedLine(picker.product,picker.kind,picker.quantity,crypto.randomUUID()));}catch{setError("ตรวจสอบราคาไม่ได้");}}}/>
   </div>}
   <div className="rounded border p-3">
    <h2 className="font-semibold">ตะกร้า</h2>
    {cart.map(l=><div className="flex items-center justify-between border-b py-2" key={l.local_id}><div>{l.name} × {l.line.quantity}<p>{l.choice_labels.join(" / ")}</p>{staleIds.includes(l.local_id)&&<p role="status">ต้องตรวจสอบราคาใหม่</p>}</div><div>{fmt(l.line.quantity*l.line.selection.expected_unit_satang)} บาท {staleIds.includes(l.local_id)&&<button type="button" onClick={()=>{const p=products.find(p=>p.id===l.line.product_id);if(p)setPicker({product:p,kind:l.line.price_kind==="special"&&p.special_satang!==null?"special":"regular",quantity:l.line.quantity,replaceId:l.local_id});else setError("ไม่พบเมนูเดิม กรุณานำออก");}}>เลือกใหม่</button>} <button type="button" onClick={()=>{setCart(c=>c.filter(x=>x.local_id!==l.local_id));setStaleIds(ids=>ids.filter(id=>id!==l.local_id));}}>นำออก</button></div></div>)}
    <p className="text-lg font-semibold">รวม {fmt(total)} บาท</p>
    <button type="button" disabled={!cart.length||!!picker||total<=0||busy||!tableValid||staleIds.length>0} className="rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50" onClick={()=>{try{
      if(editing&&canRevise&&recovery?.kind==="ready")void execute({kind:"replace",request:newReplacement(recovery,cart,crypto.randomUUID()),original:recovery});
      else if(!recovery)void execute({kind:"create",request:newCreate(cart,crypto.randomUUID(),tableId||undefined)});
    }catch{setError("ยอดหรือจำนวนรายการไม่ถูกต้อง");}}}>{editing?"ยืนยันแก้ไขบิล":"ตรวจสอบและสร้างบิล"}</button>
   </div>
  </>}
  {!blocked&&!editing&&recovery?.kind==="ready"&&<div role="dialog" aria-label="ชำระเงินสด" className="space-y-3 rounded border p-4">
   {recovery.source?.order_type==="dine_in"&&<p>ทานที่ร้าน · ตรวจสอบว่าครัวพร้อมก่อนรับเงิน</p>}
   <p className="text-xl font-semibold">ยอดที่ต้องชำระ {fmt(recovery.total_satang)} บาท</p>
   {canRevise&&recovery.source&&recovery.source.order_type==="takeaway"&&<button type="button" disabled={busy||cancelPrompt} onClick={()=>{if(recovery.source){setTableId("");loadEditCart(recovery.source.lines);setEditing(true);}}}>แก้ไขบิลก่อนรับเงิน</button>}
   {canRevise&&!cancelPrompt&&<button type="button" disabled={busy} onClick={()=>setCancelPrompt(true)}>ยกเลิกบิลก่อนรับเงิน</button>}
   {canRevise&&cancelPrompt&&<div role="alert" className="rounded border p-2">
    <p>ยืนยันยกเลิกบิลที่ยังไม่ชำระและคืนสต๊อกตามบิลเดิมหรือไม่</p>
    <button type="button" disabled={busy} onClick={()=>void execute({kind:"void",request:{action:"void",order_id:recovery.order_id,expected_total_satang:recovery.total_satang}})}>ยืนยันยกเลิกและคืนสต๊อก</button>
    <button type="button" disabled={busy} onClick={()=>setCancelPrompt(false)}>ไม่ยกเลิก</button>
   </div>}
   <label>เงินสดที่รับ <input inputMode="decimal" value={received} disabled={busy} onChange={e=>setReceived(e.target.value)}/></label>
   <button type="button" disabled={busy} onClick={()=>setReceived(fmt(recovery.total_satang))}>รับเงินพอดี</button>
   <p>เงินทอน {cash!==null&&cash>=recovery.total_satang?fmt(cash-recovery.total_satang):"—"} บาท</p>
   <button type="button" disabled={busy||cancelPrompt||cash===null||cash<recovery.total_satang} onClick={()=>{try{if(cash!==null)void execute({kind:"cash",request:newCash(recovery,cash,crypto.randomUUID())});}catch{setError("จำนวนเงินไม่ถูกต้อง");}}} className="rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50">ยืนยันรับเงินสด</button>
  </div>}
  {!blocked&&(recovery?.kind==="create"||recovery?.kind==="cash"||recovery?.kind==="replace"||recovery?.kind==="void")&&<div className="rounded border p-4">
   <p role="status">{busy?"กำลังตรวจสอบธุรกรรมเดิม...":"ผลธุรกรรมยังไม่ยืนยัน ห้ามรับเงินหรือสร้างบิลซ้ำ"}</p>
   <button type="button" disabled={busy} onClick={()=>void execute(recovery)}>ตรวจสอบด้วยคำขอเดิม</button>
  </div>}
  {recovery?.kind==="voided"&&<div className="rounded border p-4">
   {voidConfirmed?<><p>ยกเลิกบิลและคืนสต๊อกสำเร็จ</p><button type="button" disabled={blocked||busy} onClick={startAfterVoid}>เริ่มบิลใหม่</button></>:
    <button type="button" disabled={blocked||busy} onClick={()=>void execute({kind:"void",request:recovery.request})}>ตรวจสอบบิลที่ยกเลิกเดิม (ไม่คืนสต๊อกซ้ำ)</button>}
  </div>}
  {recovery?.kind==="confirmed"&&<div className="space-y-2 rounded border p-4">
   {receipt?<><h2 className="font-semibold">ชำระเงินสำเร็จ · {receipt.order_no}</h2>
    {receipt.items.map((i,n)=><div key={n}>{i.name} × {i.quantity} — {fmt(i.total_satang)} บาท {i.note&&<p>{i.note}</p>}</div>)}
    <p>รับเงิน {fmt(receipt.cash_received_satang)} · ทอน {fmt(receipt.change_satang)} บาท</p>
    <p>{receipt.print_status==="deferred"?"รอระบบจัดคิวพิมพ์ โปรดตรวจสอบกระดาษจริง":"โปรดตรวจสอบใบเสร็จเดิม ไม่ส่งพิมพ์ซ้ำอัตโนมัติ"}</p>
    <button type="button" disabled={blocked||busy} onClick={startNew}>เริ่มบิลใหม่</button>
   </>:<>
    <p role="status">บิลนี้เคยยืนยันชำระแล้ว กรุณาตรวจสอบใบเสร็จเดิมกับเซิร์ฟเวอร์ก่อนเริ่มบิลใหม่</p>
    <button type="button" disabled={blocked||busy} onClick={()=>void execute({kind:"cash",request:recovery.request})}>ตรวจสอบใบเสร็จเดิม (ไม่รับเงินซ้ำ)</button>
   </>}
  </div>}
  {canRecover&&canRevise&&hydrated&&!blocked&&!recovery&&<Pos118UnpaidRecovery recoveryKey={recoveryKey}/>}
  {canRefund&&hydrated&&!blocked&&!recovery&&<Pos118ManagerRefund recoveryKey={recoveryKey}/>}
  {recovery?.kind==="check_history"&&<div className="rounded border p-4">
   <p role="alert">มีบิลเดิมที่ต้องตรวจสอบในรายการขาย: {recovery.order_id} กรุณาให้ผู้จัดการตรวจสอบก่อนดำเนินการต่อ</p>
  </div>}
 </section>;
}
