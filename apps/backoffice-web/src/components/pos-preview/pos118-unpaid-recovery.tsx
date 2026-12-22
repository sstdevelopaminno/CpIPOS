"use client";
import {useEffect,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {parseRecoveryBills,parseRecoveryTerms,parseRecoveryResult,type RecoveryBill,type RecoveryTerms} from "@/lib/pos118/unpaid-recovery-contract";
const fmt=(n:number)=>(n/100).toFixed(2);
export function Pos118UnpaidRecovery({recoveryKey}:{recoveryKey:string}){
 const router=useRouter(),key="pos118-unpaid-recovery-v1:"+recoveryKey;
 const [bills,setBills]=useState<RecoveryBill[]|null>(null),[selected,setSelected]=useState<RecoveryBill|null>(null);
 const [pending,setPending]=useState<RecoveryTerms|null>(null),[reason,setReason]=useState(""),[pin,setPin]=useState("");
 const [confirmed,setConfirmed]=useState(false),[kitchenStopped,setKitchenStopped]=useState(false),[hydrated,setHydrated]=useState(false),[busy,setBusy]=useState(false);
 const [blocked,setBlocked]=useState(false),[message,setMessage]=useState("");
 const inFlight=useRef(false);
 useEffect(()=>{
  try{const raw=sessionStorage.getItem(key);if(raw)setPending(parseRecoveryTerms(JSON.parse(raw)));}
  catch{setBlocked(true);setMessage("อ่านคำขอกู้คืนเดิมไม่ได้ กรุณาตรวจสอบประวัติรายการขายก่อน");}
  setHydrated(true);
 },[key]);
 async function post(payload:unknown){
  const controller=new AbortController(),timer=window.setTimeout(()=>controller.abort(),15000);
  try{
   const r=await fetch("/api/pos/pos118-unpaid-recovery",{method:"POST",credentials:"same-origin",cache:"no-store",
    headers:{"Content-Type":"application/json","X-POS118-Recovery-Key":recoveryKey},
    body:JSON.stringify(payload),signal:controller.signal});
   const body=await r.json();if(!r.ok||body?.error!==null)throw Error("unconfirmed");return body.data;
  }finally{window.clearTimeout(timer);}
 }
 async function list(){
  if(!hydrated||blocked||pending||inFlight.current)return;
  inFlight.current=true;setBusy(true);setMessage("");
  try{setBills(parseRecoveryBills(await post({action:"list"})));setSelected(null);}
  catch{setMessage("ตรวจสอบบิลค้างไม่ได้ กรุณาลองใหม่");}
  finally{inFlight.current=false;setBusy(false);}
 }
 async function cancel(){
  if(!hydrated||blocked||inFlight.current||pin.trim().length<4)return;
  if(!pending&&(!selected||!confirmed||!reason.trim()||(selected.direct_food&&!kitchenStopped)))return;
  inFlight.current=true;setBusy(true);setMessage("");
  let terms:RecoveryTerms;
  try{
   terms=pending??parseRecoveryTerms({order_id:selected!.order_id,request_id:crypto.randomUUID(),
    expected_total_satang:selected!.total_satang,reason,no_cash_confirmed:true,...(selected!.direct_food?{direct_food:true,kitchen_stopped_confirmed:kitchenStopped}:{})});
   // Persist immutable terms before any network write; never persist PIN.
   sessionStorage.setItem(key,JSON.stringify(terms));setPending(terms);
   const managerPin=pin;setPin("");
   const result=parseRecoveryResult(await post({action:"cancel",...terms,manager_pin:managerPin}),terms);
   if(result.status==="pin_rejected"){setMessage("PIN ผู้จัดการไม่ถูกต้อง กรุณากรอกใหม่");return;}
   if(result.status==="pin_limited"){setMessage("ลอง PIN เกินกำหนด รอ "+result.retry_after_seconds+" วินาที");return;}
   sessionStorage.removeItem(key);setPending(null);setSelected(null);setReason("");setConfirmed(false);setKitchenStopped(false);setBills(null);
   setMessage("ตรวจสอบแล้ว: ยกเลิกบิลเดิมและคืนสต๊อกสำเร็จ ไม่มีการรับเงินเพิ่ม");router.refresh();
  }catch{setPin("");setMessage("ยังยืนยันผลไม่ได้ ห้ามสร้างคำขอใหม่ ให้ตรวจสอบด้วยคำขอเดิมหรือประวัติการขาย");}
  finally{inFlight.current=false;setBusy(false);}
 }
 return <section aria-label="กู้คืนบิลค้าง" className="space-y-2 rounded border p-4">
  <h2 className="font-semibold">กู้คืนบิลค้าง (ผู้จัดการ)</h2>
  <p>เฉพาะบิลกะนี้จากเซสชันที่หมดอายุหรือถูกยกเลิก และยังไม่ได้รับเงิน หากรับเงินไปแล้ว ห้ามยกเลิกผ่านหน้านี้ ให้ตรวจสอบยอดกับผู้จัดการก่อน</p>
  {message&&<p role="status">{message}</p>}
  {!pending&&<button type="button" disabled={!hydrated||blocked||busy} onClick={()=>void list()}>ตรวจสอบบิลค้างจากเซสชันเดิม</button>}
  {!pending&&bills&&bills.length===0&&<p>ไม่พบบิลค้างที่เข้าเงื่อนไข</p>}
  {!pending&&bills?.map(b=><button type="button" className="block rounded border p-2" disabled={busy} key={b.order_id}
    onClick={()=>{setSelected(b);setReason("");setConfirmed(false);setKitchenStopped(false);setPin("");}}>
    {b.order_no} · {b.order_type==="dine_in"?"ทานที่ร้าน":"กลับบ้าน"} · {fmt(b.total_satang)} บาท</button>)}
  {(pending||selected)&&<div role="group" aria-label="ยืนยันกู้คืน" className="space-y-2 rounded border p-3">
   <p>{pending?"คำขอกู้คืนเดิมยังไม่ยืนยัน":selected?.order_no} · {fmt(pending?.expected_total_satang??selected!.total_satang)} บาท</p>
   {!pending&&<>
    <label>เหตุผล <input value={reason} maxLength={500} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
    <label className="block"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> ตรวจสอบแล้วว่ายังไม่ได้รับเงินสดหรือเงินโอนสำหรับบิลนี้ ยืนยันยกเลิกและคืนสต๊อก</label>
    {selected?.direct_food&&<label className="block"><input type="checkbox" checked={kitchenStopped} disabled={busy} onChange={e=>setKitchenStopped(e.target.checked)}/> แจ้งครัวและตรวจสอบแล้วว่ารายการอาหารถูกหยุดจริง</label>}
   </>}
   {pending&&<p>เหตุผลเดิม: {pending.reason} · ห้ามรับเงินหรือยกเลิกซ้ำด้วยคำขอใหม่</p>}
   <label>PIN ผู้จัดการ <input type="password" autoComplete="off" maxLength={32} value={pin} disabled={busy||blocked} onChange={e=>setPin(e.target.value)}/></label>
   <button type="button" disabled={busy||blocked||pin.trim().length<4||(!pending&&(!confirmed||!reason.trim()||(selected?.direct_food&&!kitchenStopped)))} onClick={()=>void cancel()}>
    {pending?"ตรวจสอบผลด้วยคำขอเดิม":"ยืนยันยกเลิกบิลและคืนสต๊อก"}</button>
  </div>}
 </section>;
}
