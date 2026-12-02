"use client";
import {useEffect,useRef,useState} from "react";
type Attempt={key:string;cash:number;due:number};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validMoney(value:number){
 return Number.isFinite(value)&&value>0&&value<10000000000&&Math.abs(value*100-Math.round(value*100))<0.0001;
}
/** Draft cash-only form. Never submit automatically, including after a reload. */
export function PosOpticalResumeCashForm({th,orderId,shiftId,due,onCompleted}:{th:boolean;orderId:string;shiftId:string;due:number;onCompleted:()=>void}){
 const storageKey="cpipos:optical-resume:"+shiftId+":"+orderId;
 const [cash,setCash]=useState("");
 const [confirmed,setConfirmed]=useState(false);
 const [attempt,setAttempt]=useState<Attempt|null>(null);
 const [ready,setReady]=useState(false);
 const [blocked,setBlocked]=useState(false);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 const inFlight=useRef(false);
 useEffect(()=>{
  setReady(false);setBlocked(false);setAttempt(null);setCash("");setConfirmed(false);setMessage("");
  try{
   const raw=sessionStorage.getItem(storageKey);
   if(raw){
    const saved=JSON.parse(raw) as Attempt;
    if(!uuid.test(saved.key)||!validMoney(saved.cash)||saved.due!==due||saved.cash<due)throw Error("attempt_mismatch");
    setAttempt(saved);setCash(String(saved.cash));
   }
   setReady(true);
  }catch{
   setBlocked(true);
   setMessage(th?"ตรวจสอบคำสั่งเดิมไม่ได้ ห้ามรับเงินซ้ำ ให้ผู้จัดการตรวจสอบบิล":"Prior attempt cannot be verified. Do not collect again; ask a manager to reconcile.");
  }
 },[storageKey,due,th]);
 const entered=Number(cash);
 const valid=validMoney(entered)&&validMoney(due)&&entered>=due;
 const format=(v:number)=>new Intl.NumberFormat(th?"th-TH":"en-US",{maximumFractionDigits:2}).format(v)+" LAK";
 async function submit(){
  if(inFlight.current||!ready||blocked||!confirmed||!valid)return;
  inFlight.current=true;setBusy(true);setMessage("");
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   // Persist the exact tender and key before dispatch; retry only the same request.
   const current=attempt??{key:crypto.randomUUID(),cash:entered,due};
   if(current.cash!==entered||current.due!==due)throw Error("attempt_mismatch");
   sessionStorage.setItem(storageKey,JSON.stringify(current));
   setAttempt(current);
   const controller=new AbortController();
   timer=setTimeout(()=>controller.abort(),20000);
   const response=await fetch("/api/pos/optical/pending-recovery/"+encodeURIComponent(orderId)+"/resume-cash",{
    method:"POST",credentials:"include",cache:"no-store",signal:controller.signal,
    headers:{"Content-Type":"application/json","x-idempotency-key":current.key},
    body:JSON.stringify({cash_received:current.cash,expected_due:current.due,confirm_cash_received:true})
   });
   const json=await response.json();
   if(!response.ok||json.data?.order_id!==orderId||json.data?.order_status!=="completed"||
    Number(json.data?.total_paid)!==due||Number(json.data?.cash_received)!==current.cash||
    Math.round(Number(json.data?.change_amount)*100)!==Math.round((current.cash-due)*100))throw Error("result_unverified");
   // Keep the immutable attempt until reconciliation/history confirms the bill.
   onCompleted();
  }catch{
   setConfirmed(false);
   setMessage(th?"ยังยืนยันผลไม่ได้ ห้ามรับเงินเพิ่มหรือสร้างบิลใหม่ ตรวจสอบประวัติขายก่อน หากต้องส่งซ้ำให้ใช้คำสั่งเดิมเท่านั้น":"Result unverified. Do not collect more cash or create another bill. Check history first; retry only the original request.");
  }finally{
   if(timer!==undefined)clearTimeout(timer);
   inFlight.current=false;setBusy(false);
  }
 }
 return <div className="mt-3 space-y-2 rounded-lg border border-blue-200 bg-blue-50 p-3">
  <h3 className="font-bold">{th?"รับเงินสดบิลเดิม":"Resume original bill — cash"}</h3>
  <p>{th?"ยอดที่ต้องชำระ":"Amount due"}: <strong>{format(due)}</strong></p>
  {attempt?<p className="font-medium text-amber-900">{th?"มีคำสั่งเดิมที่ต้องตรวจสอบ ห้ามรับเงินจากลูกค้าซ้ำ":"An existing attempt requires verification. Do not collect cash again."}</p>:null}
  <label className="block">{th?"เงินสดที่ได้รับจริง":"Cash actually received"}
   <input className="mt-1 block w-full rounded border border-slate-300 bg-white p-2" inputMode="decimal" value={cash}
    disabled={!ready||blocked||busy||Boolean(attempt)} onChange={e=>{setCash(e.target.value);setConfirmed(false);}}/>
  </label>
  <p>{th?"เงินทอน":"Change"}: {valid?format(Math.round((entered-due)*100)/100):"—"}</p>
  <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} disabled={!ready||blocked||busy||!valid} onChange={e=>setConfirmed(e.target.checked)}/>
   {attempt?(th?"ตรวจสอบแล้วและยืนยันให้ส่งคำสั่งเดิม โดยไม่รับเงินเพิ่ม":"Verified: retry the original request without collecting cash again"):(th?"ยืนยันว่าได้รับเงินจริงสำหรับบิลนี้และไม่ได้บันทึกซ้ำ":"Confirm actual cash received for this bill, not a duplicate")}</label>
  {message?<p role="alert" className="text-red-800">{message}</p>:null}
  <button type="button" disabled={!ready||blocked||busy||!valid||!confirmed} onClick={()=>void submit()} className="rounded bg-blue-700 px-4 py-2 font-bold text-white disabled:opacity-40">
   {busy?(th?"กำลังตรวจสอบผล":"Verifying"):attempt?(th?"ส่งคำสั่งเดิมอีกครั้ง":"Retry original request"):(th?"ยืนยันรับชำระ":"Confirm payment")}
  </button>
  <p className="text-xs">{th?"ยังไม่รองรับพิมพ์ใบเสร็จอัตโนมัติจากหน้านี้":"Automatic receipt printing is not yet supported here."}</p>
 </div>;
}
