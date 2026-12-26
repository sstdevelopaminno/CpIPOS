"use client";

import {useEffect,useState,useRef} from "react";
import {parseRwLiveCashIntent} from "@/lib/retail-wholesale/live-cash-contract";
import {type RwAtomicStatus,type RwAtomicPaid} from "@/lib/retail-wholesale/live-reconciliation";
import {rwUuid} from "@/lib/retail-wholesale/canonical-boundary";
import {MOBILE_JOURNAL_KEY,type MobileJournal,type MobileCashDraft,mobileMoneyMinor,readMobileJournal,writeMobileJournal,clearMobileJournal,assertMobileJournalScope,parseMobilePaidStatus,mobileCheckoutEvidence,mobileAckData,verifyMobileAck,verifyMobileClose,recoverMobileClose} from "@/lib/retail-wholesale/mobile-payment-journal";
const btn={padding:12,border:"1px solid #b5c4d4",borderRadius:8,fontSize:16};
const baht=(n:number)=>(n/100).toFixed(2);
type Props={shiftId:string;draft:MobileCashDraft|null;canClose:boolean;parentBusy:boolean;onBlock:(blocked:boolean)=>void;onSettled:()=>void;onClosed:()=>void};
export default function MobilePaymentPanel({shiftId,draft,canClose,parentBusy,onBlock,onSettled,onClosed}:Props){
 const [ready,setReady]=useState(false),[working,setWorking]=useState(false),[message,setMessage]=useState("");
 const [received,setReceived]=useState(""),[counted,setCounted]=useState("");
 const [journal,setJournal]=useState<MobileJournal|null>(null),[status,setStatus]=useState<RwAtomicStatus|null>(null);
 const active=useRef(false);
 const paid=status&&(status.status==="snapshot_paid"||status.status==="acknowledged_paid")?status:null;
 const disabled=working||parentBusy;
 // Cross-tab journal changes invalidate the current decision. The network call
 // also rechecks journal/remote pending inside the exclusive lock.
 useEffect(()=>{
  function changed(e:StorageEvent){if(e.key===MOBILE_JOURNAL_KEY||e.key===null){setReady(false);setStatus(null);onBlock(true);setMessage("สถานะรายการเปลี่ยนจากอีกหน้าต่าง กรุณาตรวจสอบอีกครั้ง");}}
  window.addEventListener("storage",changed);
  return ()=>window.removeEventListener("storage",changed);
 },[onBlock]);
 async function rpc(action:string,input:object):Promise<unknown>{
  const res=await fetch("/api/mobile-counter/transactions",{method:"POST",credentials:"same-origin",cache:"no-store",
   headers:{"Content-Type":"application/json","x-mobile-shift":shiftId},body:JSON.stringify({action,input}),signal:AbortSignal.timeout(40000)});
  const result=await res.json();
  if(!res.ok||!result||!Object.hasOwn(result,"data"))throw new Error("ยังยืนยันผลไม่ได้ กรุณาตรวจสอบรายการเดิม ห้ามรับเงินซ้ำ");
  return result.data;
 }
 async function locked(fn:()=>Promise<void>){
  if(active.current||parentBusy)return;
  active.current=true;setWorking(true);setMessage("");setReady(false);onBlock(true);
  try{
   if(!navigator.locks)throw new Error("เบราว์เซอร์นี้ไม่รองรับการป้องกันบิลซ้ำ กรุณาใช้เครื่องที่รองรับ");
   await navigator.locks.request(MOBILE_JOURNAL_KEY,{mode:"exclusive",ifAvailable:true},async lock=>{
    if(!lock)throw new Error("อีกหน้าต่างกำลังดำเนินรายการ กรุณาตรวจสอบก่อน");
    await fn();
   });
  }catch(e){setReady(false);onBlock(true);setMessage(e instanceof Error?e.message:"ยังยืนยันผลไม่ได้ ห้ามชำระซ้ำ");}
  finally{active.current=false;setWorking(false);}
 }
 async function pending(){
  const raw=await rpc("pending",{});
  if(!Array.isArray(raw)||raw.length>1)throw new Error("รายการค้างไม่ถูกต้อง กรุณาติดต่อผู้ดูแล");
  return raw.length?rwUuid(raw[0]?.requestId):null;
 }
 async function reconcile(j:Extract<MobileJournal,{kind:"cash"}>){
  const result=parseMobilePaidStatus(await rpc("status",{requestId:j.requestId}),j);
  setStatus(result);setReady(false);onBlock(true);
 }
 async function discover(releaseWhenEmpty=true){
  let j=readMobileJournal(localStorage);
  if(j){
   assertMobileJournalScope(j,shiftId);setJournal(j);
   if(j.kind==="close"){
    const receipt=await recoverMobileClose(localStorage,j,()=>rpc("close_status",{}));
    if(!receipt)throw new Error("Server ยังยืนยันผลปิดกะไม่ได้ ห้ามปิดซ้ำ กรุณาตรวจสอบกับผู้ดูแล");
    setJournal(null);setMessage("กู้หลักฐานปิดกะแล้ว "+baht(receipt.actualMinor)+" บาท");onClosed();return null;
   }
  }
  const requestId=await pending();
  if(j&&j.kind==="cash"&&requestId&&requestId!==j.requestId)throw new Error("พบรายการค้างไม่ตรงกัน กรุณาติดต่อผู้ดูแล");
  if(!j&&requestId){j={version:1,shiftId,kind:"cash",requestId,intent:null};writeMobileJournal(localStorage,j);}
  setJournal(j);setStatus(null);
  if(j&&j.kind==="cash"){await reconcile(j);return null;}
  if(releaseWhenEmpty){setReady(true);onBlock(false);}return true;
 }
 async function sendCash(j:Extract<MobileJournal,{kind:"cash"}>){
  if(!j.intent)throw new Error("ไม่พบข้อมูลบิลต้นฉบับ ห้ามสร้างบิลใหม่");
  setJournal(j);setStatus(null);setReady(false);onBlock(true);
  // Local durable record precedes network dispatch. Never send a new request ID
  // on a lost response. A successful writer response still needs exact status.
  mobileCheckoutEvidence(await rpc("checkout",j.intent),j);
  await reconcile(j);
 }
 function start(){
  void locked(async()=>{
   if(!draft||!ready)throw new Error("ต้องคำนวณราคาและตรวจสอบรายการค้างก่อน");
   const receivedMinor=mobileMoneyMinor(received);
   if(receivedMinor<draft.expectedMinor)throw new Error("เงินสดที่รับไม่พอ");
   if(!(await discover(false)))return;
   const intent=parseRwLiveCashIntent({...draft,requestId:crypto.randomUUID(),receivedMinor});
   const j:MobileJournal={version:1,shiftId,kind:"cash",requestId:intent.requestId,intent};
   writeMobileJournal(localStorage,j);
   await sendCash(j);
  });
 }
 function retrySame(){
  void locked(async()=>{
   const j=readMobileJournal(localStorage);if(!j||j.kind!=="cash"||!j.intent)throw new Error("ไม่พบข้อมูลบิลเดิม");
   assertMobileJournalScope(j,shiftId);
   const remote=await pending();
   if(remote&&remote!==j.requestId)throw new Error("พบรายการค้างไม่ตรงกัน กรุณาติดต่อผู้ดูแล");
   setJournal(j);
   const evidence=parseMobilePaidStatus(await rpc("status",{requestId:j.requestId}),j);
   setStatus(evidence);
   if(evidence.status!=="unknown"&&evidence.status!=="registered_unknown")return;
   await sendCash(j);
  });
 }
 function acknowledge(evidence:RwAtomicPaid){
  void locked(async()=>{
   const j=readMobileJournal(localStorage);if(!j||j.kind!=="cash")throw new Error("ไม่พบรายการเดิม");
   assertMobileJournalScope(j,shiftId);
   const current=parseMobilePaidStatus(await rpc("status",{requestId:j.requestId}),j);
   if((current.status!=="snapshot_paid"&&current.status!=="acknowledged_paid")||
    JSON.stringify(mobileAckData(current))!==JSON.stringify(mobileAckData(evidence)))throw new Error("หลักฐานการจ่ายเงินเปลี่ยน กรุณาตรวจสอบใหม่");
   verifyMobileAck(await rpc("ack",mobileAckData(current)),current);
   clearMobileJournal(localStorage,j);
   setJournal(null);setStatus(null);setReceived("");onSettled();
   setMessage("ยืนยันยอดขายและเงินทอนแล้ว");setReady(true);onBlock(false);
  });
 }
 function close(){
  void locked(async()=>{
   if(!canClose||!ready||!(await discover(false)))return;
   const actualMinor=mobileMoneyMinor(counted);
   const j:MobileJournal={version:1,shiftId,kind:"close",actualMinor};
   writeMobileJournal(localStorage,j);setJournal(j);
   const receipt=verifyMobileClose(await rpc("close",{actualMinor}),j);
   clearMobileJournal(localStorage,j);setJournal(null);setCounted("");
   setMessage("ยืนยันยอดปิดกะ "+baht(receipt.actualMinor)+" บาท");onClosed();
  });
 }
 let receivedMinor:number|null=null;try{receivedMinor=mobileMoneyMinor(received);}catch{/* incomplete input */}
 return <section aria-label="รับเงินสดและปิดกะ" style={{display:"grid",gap:10}}>
  <h2>รับเงินสด</h2>
  <button style={btn} disabled={disabled} onClick={()=>void locked(async()=>{await discover();})}>ตรวจสอบรายการค้าง / สถานะบิล</button>
  {journal?.kind==="cash"&&<p>รายการ: {journal.requestId}</p>}
  {paid&&<div role="status">บิล {paid.orderId}<p>ยอดขาย {baht(paid.paidMinor)} · รับ {baht(paid.receivedMinor)} · ทอน {baht(paid.changeMinor)} บาท</p>
   <button style={btn} disabled={disabled} onClick={()=>acknowledge(paid)}>ยืนยันยอดรับและเงินทอน</button></div>}
  {status&&(status.status==="unknown"||status.status==="registered_unknown")&&<><p>ยังไม่ยืนยันผลบิลเดิม ห้ามรับเงินซ้ำ</p>
   {journal?.kind==="cash"&&journal.intent&&<button style={btn} disabled={disabled} onClick={retrySame}>ส่งบิลเดิมอีกครั้ง (ไม่สร้างบิลใหม่)</button>}</>}
  {status?.status==="review_required"&&<p role="alert">ต้องให้ผู้ดูแลตรวจสอบ ห้ามสร้างบิลใหม่</p>}
  {ready&&draft&&<><label>เงินสดที่รับจริง <input style={btn} inputMode="decimal" value={received} disabled={disabled} onChange={e=>setReceived(e.target.value)}/></label>
   <p>ยอด {baht(draft.expectedMinor)} บาท{receivedMinor!==null&&receivedMinor>=draft.expectedMinor&&" · ทอน "+baht(receivedMinor-draft.expectedMinor)+" บาท"}</p>
   <button style={btn} disabled={disabled||receivedMinor===null||receivedMinor<draft.expectedMinor} onClick={start}>ยืนยันรับเงินและบันทึกขาย</button></>}
  {ready&&canClose&&<><label>เงินสดนับจริงก่อนปิดกะ <input style={btn} inputMode="decimal" value={counted} disabled={disabled} onChange={e=>setCounted(e.target.value)}/></label><button style={btn} disabled={disabled||!counted} onClick={close}>กระทบยอดและปิดกะ</button></>}
  <p role="status">{message}</p>
 </section>;
}
