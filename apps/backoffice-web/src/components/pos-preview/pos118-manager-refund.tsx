"use client";

import {useEffect,useRef,useState} from "react";
import {parseRefundConfirmation,parseRefundQuote,parseRefundRecovery,parseRefundRequest,parseRefundReservation,parseRefundSummary,parseRefundTerms,type RefundRecovery,type RefundRequest} from "@/lib/pos118/checkout-contract";
const fmt=(n:number)=>(n/100).toFixed(2);
type Quote=Extract<ReturnType<typeof parseRefundQuote>,{status:"eligible"}>;
type Summary=ReturnType<typeof parseRefundSummary>;
export function Pos118ManagerRefund({recoveryKey}:{recoveryKey:string}){
 const key="pos118-refund-v1:"+recoveryKey;
 const [ready,setReady]=useState(false);
 const [blocked,setBlocked]=useState(false);
 const [busy,setBusy]=useState(false);
 const [orderNo,setOrderNo]=useState("");
 const [quote,setQuote]=useState<Quote|null>(null);
 const [summary,setSummary]=useState<Summary|null>(null);
 const [stock,setStock]=useState<""|"yes"|"no">("");
 const [reason,setReason]=useState("");
 const [pin,setPin]=useState("");
 const [recovery,setRecovery]=useState<RefundRecovery|null>(null);
 const [fresh,setFresh]=useState(false);
 const [returned,setReturned]=useState(false);
 const [message,setMessage]=useState("");
 const flight=useRef(false);
 useEffect(()=>{
  try{const raw=sessionStorage.getItem(key);if(raw)setRecovery(parseRefundRecovery(JSON.parse(raw)));}
  catch{setBlocked(true);setMessage("อ่านรายการคืนเงินค้างไม่ได้ ห้ามจ่ายเงินซ้ำ");}
  setReady(true);
 },[key]);
 function save(next:RefundRecovery){sessionStorage.setItem(key,JSON.stringify(next));setRecovery(next);}
 function clear(){sessionStorage.removeItem(key);setRecovery(null);setFresh(false);setReturned(false);setQuote(null);setStock("");setReason("");setPin("");}
 async function send(input:RefundRequest,state?:RefundRecovery){
  if(!ready||blocked||flight.current)return;
  flight.current=true;setBusy(true);setMessage("");
  const controller=new AbortController(),timer=window.setTimeout(()=>controller.abort(),15000);
  try{
   if(state)save(state); // before every write, exact terms only; never PIN
   if(input.action==="prepare")setPin("");
   const r=await fetch("/api/pos/pos118-refund",{method:"POST",credentials:"same-origin",cache:"no-store",
    headers:{"Content-Type":"application/json","X-POS118-Recovery-Key":recoveryKey},body:JSON.stringify(input),signal:controller.signal});
   const result=await r.json();
   if(!r.ok||result?.error!==null)throw Error("unconfirmed");
   if(input.action==="quote"){
    const q=parseRefundQuote(result.data);
    if(q.order_no!==input.order_no)throw Error("quote_mismatch");
    if(q.status==="pending"){
     save({stage:"prepare",terms:q.terms});
     setFresh(false);setMessage("พบรายการอนุมัติคืนเงินค้างในกะนี้ ยืนยัน PIN เพื่อกระทบยอดเดิมเท่านั้น ห้ามจ่ายซ้ำ");
    }else{setQuote(q);setStock("");setReason("");}
   }else if(input.action==="summary")setSummary(parseRefundSummary(result.data));
   else if(input.action==="prepare"){
    if(!state)throw Error("missing_recovery");
    const response=parseRefundReservation(result.data,state.terms);
    if(response.status==="reserved"){
     save({stage:"reserved",terms:state.terms});
     setFresh(!response.duplicate_request);
     setReturned(false);
    }else{
     // PIN rejected/limited is definitive for this authorization attempt;
     // any earlier server reservation remains durable, never released.
     clear();setMessage(response.status==="pin_limited"?"ลองใหม่หลัง "+response.retry_after_seconds+" วินาที":"PIN ไม่ถูกต้อง กรุณาค้นหาบิลใหม่");
    }
   }else{
    if(!state)throw Error("missing_recovery");
    const response=parseRefundConfirmation(result.data,state.terms);
    if(response.status!=="recorded")throw Error("unconfirmed");
    clear();setSummary(null);
    setMessage("บันทึกคืนเงิน "+fmt(response.refund.refund_satang)+" บาทแล้ว · "+(response.refund.return_stock?"คืนสต๊อกแล้ว":"ไม่คืนสต๊อก")+" · เลขอ้างอิง "+response.refund.refund_id);
   }
  }catch{
   setFresh(false);
   setMessage(input.action==="quote"?"ไม่สามารถตรวจสอบบิลหรือมีรายการค้างอยู่":input.action==="summary"?"ตรวจสอบยอดไม่ได้":"ยังยืนยันผลไม่ได้ ห้ามจ่ายเงินคืนซ้ำ ตรวจสอบคำขอเดิม");
  }finally{window.clearTimeout(timer);flight.current=false;setBusy(false);}
 }
 function prepare(){
  try{
   const terms=recovery?.stage==="prepare"?recovery.terms:quote&&stock?parseRefundTerms({order_id:quote.order_id,request_id:crypto.randomUUID(),refund_satang:quote.refund_satang,return_stock:stock==="yes",reason}):null;
   if(!terms)return;
   const request=parseRefundRequest({action:"prepare",...terms,manager_pin:pin});
   if(request.action==="prepare")void send(request,{stage:"prepare",terms});
  }catch{setMessage("กรุณาตรวจสอบเหตุผล ตัวเลือกคืนสต๊อก และ PIN");}
 }
 function finish(){
  if(!recovery||recovery.stage==="prepare"||!returned)return;
  const terms=recovery.terms;
  setFresh(false);
  void send({action:"finish",...terms,cash_returned:true},{stage:"finish",terms});
 }
 return <section className="space-y-3 rounded border p-4" aria-label="คืนเงินเต็มบิลสำหรับผู้จัดการ">
  <h2 className="font-semibold">คืนเงินสดเต็มบิล</h2>
  {message&&<p role="status">{message}</p>}
  {!ready&&<p>กำลังตรวจสอบรายการค้าง...</p>}
  {ready&&!blocked&&!recovery&&<>
   <label className="block">เลขบิลเดิม <input value={orderNo} disabled={busy} maxLength={200} onChange={e=>{setOrderNo(e.target.value);setQuote(null);}}/></label>
   <button type="button" disabled={busy||!orderNo.trim()} onClick={()=>void send({action:"quote",order_no:orderNo.trim()})}>ตรวจสอบบิลที่ชำระเงินสด</button>
   {quote&&<>
    <p>บิล {quote.order_no} · ยอดคืน {fmt(quote.refund_satang)} บาท</p>
    <label className="block">คืนสต๊อก <select value={stock} disabled={busy} onChange={e=>setStock(e.target.value==="yes"?"yes":e.target.value==="no"?"no":"")}><option value="">เลือก</option><option value="yes">คืนสต๊อกทั้งหมดตามบิล</option><option value="no">ไม่คืนสต๊อก</option></select></label>
    <label className="block">เหตุผล <input value={reason} maxLength={500} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
   </>}
  </>}
  {ready&&!blocked&&(recovery?.stage==="prepare"||(!recovery&&quote))&&<>
   {recovery&&<p role="alert">มีคำขอเดิมค้าง · {fmt(recovery.terms.refund_satang)} บาท ห้ามจ่ายคืนจนกว่าจะตรวจสอบ</p>}
   <label className="block">PIN ผู้จัดการ <input type="password" autoComplete="off" value={pin} maxLength={32} disabled={busy} onChange={e=>setPin(e.target.value)}/></label>
   <button type="button" disabled={busy||pin.trim().length<4||(!recovery&&(!stock||!reason.trim()))} onClick={prepare}>{recovery?"ตรวจสอบคำขอเดิม":"อนุมัติก่อนคืนเงิน"}</button>
  </>}
  {recovery&&recovery.stage!=="prepare"&&<>
   <p>ยอดคืน {fmt(recovery.terms.refund_satang)} บาท · {recovery.terms.return_stock?"คืนสต๊อก":"ไม่คืนสต๊อก"}</p>
   <p role="alert">{fresh?"PIN ผ่านและจองรายการแล้ว ให้ผู้จัดการส่งเงินสดคืนลูกค้าหนึ่งครั้งเท่านั้น":"มีรายการคืนเงินที่อนุมัติแล้ว ตรวจสอบว่าเงินถูกส่งคืนไปหรือยัง ห้ามจ่ายซ้ำ หากไม่แน่ใจให้ตรวจสอบเงินสดและหลักฐานก่อน"}</p>
   <label className="block"><input type="checkbox" checked={returned} disabled={busy||blocked} onChange={e=>setReturned(e.target.checked)}/> ยืนยันจากหลักฐานว่าได้ส่งเงินจริงคืนลูกค้าแล้วหนึ่งครั้ง</label>
   <button type="button" disabled={busy||blocked||!returned} onClick={finish}>{recovery.stage==="finish"?"ตรวจสอบการบันทึกเดิม (ไม่จ่ายซ้ำ)":"บันทึกการคืนเงินที่ส่งคืนแล้ว"}</button>
  </>}
  <div className="border-t pt-3">
   <button type="button" disabled={!ready||blocked||busy} onClick={()=>void send({action:"summary"})}>ตรวจสอบยอดขายและคืนเงินของกะนี้</button>
   {summary&&<dl className="space-y-1">
    <div><dt>ยอดขายเงินสดรวมบิลเดิมและบิลใหม่</dt><dd>{fmt(summary.gross_cash_satang)} บาท</dd></div>
    <div><dt>ยอดโอนที่ชำระแล้ว</dt><dd>{fmt(summary.gross_transfer_satang)} บาท</dd></div>
    <div><dt>ยอดคืนเงินสด</dt><dd>{fmt(summary.recorded_cash_refund_satang)} บาท</dd></div>
    <div><dt>เงินสดสุทธิหลังหักคืนเงิน</dt><dd>{fmt(summary.net_cash_satang)} บาท</dd></div>
    <div><dt>เงินสดตั้งต้น</dt><dd>{summary.opening_cash_satang===null?"ไม่พบข้อมูล":fmt(summary.opening_cash_satang)+" บาท"}</dd></div>
    <div><dt>เงินสดตั้งต้น + เงินสดสุทธิจากการขาย</dt><dd>{summary.opening_plus_net_sales_cash_satang===null?"ยังคำนวณไม่ได้":fmt(summary.opening_plus_net_sales_cash_satang)+" บาท"}</dd></div>
    <div><dt>คืนเงินยังไม่ยืนยัน</dt><dd>{summary.unreconciled_count} รายการ</dd></div>
    <p>เฉพาะยอดขายและยอดคืนเงิน POS-118 ของกะนี้ ไม่รวมรายการเงินสดเข้าออกอื่น ไม่ใช่ยอดลิ้นชักหรือรายงานปิดกะรวม</p>
   </dl>}
  </div>
 </section>;
}
