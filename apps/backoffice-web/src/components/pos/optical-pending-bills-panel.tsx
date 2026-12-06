"use client";
import {useEffect,useRef,useState} from "react";
import {PosManagerApprovalModal} from "@/components/pos-ui/pos-manager-approval-modal";
import type {SalesCurrencyCode} from "@/lib/pos-money";
import type {Language} from "@/lib/i18n";
import {shiftBillRecoveryHref} from "@/lib/pos-shift-bill-recovery";
import {formatSalesMoney} from "@/lib/pos-money";
type Blocker={order_id:string;order_no:string;status:string;total:number|null;created_at:string;paid_total:number|null;currency_code:SalesCurrencyCode;payment_evidence:boolean;can_cancel:boolean;can_pay_cash:boolean};
type Pending={shift_id:string;count:number;page:number;size:number;blockers:Blocker[]};
export function OpticalPendingBillsPanel({lang,recovery,onVerified,onChanged,onDismiss}:{lang:Language;recovery:{shiftId:string;orderId:string}|null;onVerified:(data:Pending|null)=>void;onChanged:()=>void;onDismiss?:()=>void}){
 const [page,setPage]=useState(1),[revision,setRevision]=useState(0),[data,setData]=useState<Pending|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState("");
 const [confirm,setConfirm]=useState<Blocker|null>(null),[approval,setApproval]=useState<Blocker|null>(null),[cancelBusy,setCancelBusy]=useState(false),[notice,setNotice]=useState("");
 const cancelLock=useRef(false);
 const [cashTarget,setCashTarget]=useState<Blocker|null>(null);
 const tr=(th:string,en:string,lo:string)=>lang==="th"?th:lang==="lo"?lo:en;
 useEffect(()=>{
  const c=new AbortController();
  let disposed=false;
  const timeout=window.setTimeout(()=>{if(!disposed){c.abort();setBusy(false);setError("TIMEOUT");}},10000);
  setBusy(true);setError("");setData(null);onVerified(null);
  void (async()=>{
   try{
    const r=await fetch("/api/pos/optical/shift-close-blockers?workspace=1&page="+page,{cache:"no-store",credentials:"same-origin",signal:c.signal});
    const b=await r.json() as {data?:Pending;error?:{code?:string;message?:string}};
    if(c.signal.aborted)return;
    if(!r.ok||!b.data){
      if(b.error?.code==="missing_active_shift"||b.error?.code==="shift_not_open"){setError("NO_SHIFT");return;}
      throw Error(b.error?.message??"Pending bill check failed");
    }
    if(page>Math.max(1,Math.ceil(b.data.count/b.data.size))){setPage(Math.max(1,Math.ceil(b.data.count/b.data.size)));return;}
    setData(b.data);onVerified(b.data);
   }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:String(e));}
   finally{window.clearTimeout(timeout);if(!c.signal.aborted&&!disposed)setBusy(false);}
  })();
  return()=>{disposed=true;window.clearTimeout(timeout);c.abort();};
 },[page,revision,onVerified]);
 useEffect(()=>{
  const refresh=()=>setRevision(v=>v+1);
  window.addEventListener("cpipos-pos-alerts-refresh",refresh);
  return()=>window.removeEventListener("cpipos-pos-alerts-refresh",refresh);
 },[]);
 async function cancelApproved(approvalId:string){
  if(cancelLock.current||!approval||!data||!data.blockers.some(b=>b.order_id===approval.order_id&&b.can_cancel))return;
  const target=approval,shiftId=data.shift_id;
  cancelLock.current=true;setCancelBusy(true);setApproval(null);setConfirm(null);setNotice("");
  const c=new AbortController(),timeout=window.setTimeout(()=>c.abort(),15000);
  try{
   const r=await fetch("/api/pos/optical/shift-close-blockers/cancel",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},signal:c.signal,
    body:JSON.stringify({shift_id:shiftId,order_id:target.order_id,approval_id:approvalId,confirmed_no_funds:true})});
   const b=await r.json() as {data?:{id:string;status:string};error?:{message?:string}};
   if(!r.ok||b.data?.id!==target.order_id||b.data.status!=="cancelled")throw Error(b.error?.message??"Cancellation outcome unknown");
   setNotice(tr("ยกเลิกบิลสำเร็จ กรุณาตรวจสอบกะอีกครั้ง","Bill cancelled. Recheck shift.","ຍົກເລີກບິນແລ້ວ ກວດກະອີກຄັ້ງ"));
  }catch{
   setNotice(tr("ยังยืนยันผลยกเลิกไม่ได้ กรุณาตรวจสอบสถานะก่อนทำซ้ำ","Cancellation not confirmed. Check state before retry.","ຍັງຢືນຢັນຜົນບໍ່ໄດ້ ກວດສະຖານະກ່ອນ"));
  }finally{
   window.clearTimeout(timeout);cancelLock.current=false;setCancelBusy(false);
   setRevision(v=>v+1);onChanged();
   window.dispatchEvent(new Event("cpipos-pos-alerts-refresh"));
  }
 }
 async function receiveExactCash(){
  if(cancelLock.current||!cashTarget||!data||!data.blockers.some(b=>b.order_id===cashTarget.order_id&&b.can_pay_cash))return;
  const target=cashTarget,amount=Number(target.total);
  cancelLock.current=true;setCancelBusy(true);setCashTarget(null);setNotice("");
  const c=new AbortController(),timeout=window.setTimeout(()=>c.abort(),15000);
  try{
   const r=await fetch("/api/pos/optical/shift-close-blockers/pay-cash",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},signal:c.signal,body:JSON.stringify({shift_id:data.shift_id,order_id:target.order_id,amount,confirmed_exact_cash:true})});
   const b=await r.json() as {data?:{order_id:string;status:string;total_paid:number}};
   if(!r.ok||b.data?.order_id!==target.order_id||b.data.status!=="completed"||Number(b.data.total_paid)!==amount)throw Error("unconfirmed");
   setNotice(tr("บันทึกรับเงินสดในบิลเดิมแล้ว ตรวจสอบใบเสร็จในประวัติการขาย","Existing bill paid. Check receipt in sales history.","ຮັບເງິນບິນເດີມແລ້ວ ກວດໃບຮັບເງິນໃນປະຫວັດຂາຍ"));
  }catch{setNotice(tr("ยังยืนยันผลรับเงินไม่ได้ ห้ามรับเงินซ้ำ กรุณาตรวจสอบบิลเดิม","Payment unconfirmed. Do not collect cash twice. Check the original bill.","ຍັງຢືນຢັນການຮັບເງິນບໍ່ໄດ້ ຢ່າຮັບເງິນຊ້ຳ"));}
  finally{window.clearTimeout(timeout);cancelLock.current=false;setCancelBusy(false);setRevision(v=>v+1);onChanged();window.dispatchEvent(new Event("cpipos-pos-alerts-refresh"));}
 }
 return <section id="optical-pending-bills" data-testid="optical-pending-bills" className="mb-4 min-w-0 rounded-xl border border-amber-300 bg-amber-50 p-3">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <h2 className="font-bold text-amber-950">{tr("บิลขายค้างในกะปัจจุบัน","Pending sales in current shift","ບິນຂາຍຄ້າງໃນກະປັດຈຸບັນ")} {data?data.count:""}</h2>
   <div className="flex flex-wrap gap-2">{onDismiss?<button type="button" disabled={cancelBusy||Boolean(approval)||Boolean(confirm)||Boolean(cashTarget)} onClick={onDismiss} className="min-h-11 rounded-lg border bg-white px-3 font-semibold disabled:opacity-50">{tr("ปิด","Close","ປິດ")}</button>:null}<button type="button" disabled={busy||cancelBusy} onClick={()=>setRevision(v=>v+1)} className="min-h-11 rounded-lg border border-amber-400 bg-white px-3 font-semibold disabled:opacity-50">{tr("ตรวจสอบใหม่","Refresh","ກວດສອບໃໝ່")}</button></div>
  </div>
  <p className="text-xs text-amber-900">{tr("รายการจาก Server ไม่ใช่ตะกร้าหรือบิลพักในเครื่อง ไม่รวมใบงานมัดจำ Optical","Server orders, not the local cart or held bills. Optical deposits are separate.","ລາຍການຈາກ Server ບໍ່ແມ່ນກະຕ່າ ຫຼື ບິນພັກ; ໃບມັດຈຳແຍກຕ່າງຫາກ")}</p>
  {busy?<p role="status" className="p-3">{tr("กำลังตรวจสอบ...","Checking...","ກຳລັງກວດສອບ...")}</p>:null}
  {error?<p role="alert" className="p-2 text-sm text-rose-800">{error==="NO_SHIFT"?tr("ไม่มีกะเปิด","No active shift","ບໍ່ມີກະເປີດ"):tr("ยังยืนยันบิลค้างไม่ได้ กรุณาตรวจสอบใหม่","Unable to verify pending bills. Retry.","ກວດສອບບິນຄ້າງບໍ່ໄດ້ ກະລຸນາລອງໃໝ່")}</p>:null}
  {data&&data.count===0?<p role="status" className="p-2 font-semibold text-emerald-800">{tr("ไม่พบบิลขายค้างในกะนี้","No pending sales in this shift","ບໍ່ມີບິນຂາຍຄ້າງ")}</p>:null}
  {data?.blockers.map(b=>{
   const link=shiftBillRecoveryHref(data.shift_id,b.order_id);
   const selected=recovery?.shiftId===data.shift_id&&recovery.orderId===b.order_id;
   return <article key={b.order_id} className={"mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white p-3 "+(selected?"border-blue-500":"border-amber-200")}>
    <div className="min-w-0"><strong className="break-all">{b.order_no} · {b.total===null?"—":formatSalesMoney(Number(b.total),b.currency_code)}</strong>
     <p className="text-xs">{b.status} · {tr("รับเงินที่บันทึก","Recorded paid","ຍອດຮັບເງິນ")}: {formatSalesMoney(Number(b.paid_total??0),b.currency_code)}</p>
     <p className="text-xs text-amber-900">{b.payment_evidence?tr("พบหลักฐาน/สถานะการรับเงิน ต้องตรวจสอบก่อน","Payment evidence exists; reconcile first","ພົບຫຼັກຖານຊຳລະ ຕ້ອງກວດສອບ"):tr("ไม่พบหลักฐานรับเงินในระบบ ต้องยืนยันกับผู้จัดการ","No recorded payment evidence; verify with manager","ບໍ່ພົບຫຼັກຖານຮັບເງິນ ກວດສອບກັບຜູ້ຈັດການ")}</p>
    </div>
    {b.can_pay_cash?<button type="button" disabled={busy||cancelBusy||Boolean(approval)||Boolean(confirm)} onClick={()=>setCashTarget(b)} className="min-h-11 rounded-lg border border-emerald-500 bg-white px-3 font-semibold text-emerald-900">{tr("รับเงินสดบิลเดิม","Pay existing bill in cash","ຮັບເງິນສົດບິນເດີມ")}</button>:null}
    {b.can_cancel?<button type="button" disabled={busy||cancelBusy||Boolean(approval)||Boolean(cashTarget)} onClick={()=>setConfirm(b)} className="min-h-11 rounded-lg border border-rose-300 bg-white px-3 font-semibold text-rose-800 disabled:opacity-40">{tr("ยกเลิกบิลที่ยังไม่รับเงิน","Cancel unpaid bill","ຍົກເລີກບິນທີ່ຍັງບໍ່ຮັບເງິນ")}</button>:null}
    {link&&!selected?<a href={link} className="inline-flex min-h-11 items-center rounded-lg border border-blue-300 px-3 font-semibold text-blue-800">{tr("ตรวจสอบบิล","Inspect bill","ກວດສອບບິນ")}</a>:null}
   </article>;
  })}
  {cashTarget&&data?.blockers.some(b=>b.order_id===cashTarget.order_id&&b.can_pay_cash)?<div role="alert" className="mt-3 rounded-lg border border-emerald-500 bg-white p-3"><strong>{cashTarget.order_no} · {formatSalesMoney(Number(cashTarget.total),cashTarget.currency_code)}</strong><p>{tr("ยืนยันเฉพาะเมื่อรับเงินสดตรงจำนวนนี้แล้ว ไม่รับเงินซ้ำและไม่ใช่เงินโอน","Confirm only after receiving this exact amount in cash. Do not collect twice or use for transfers.","ຢືນຢັນເມື່ອຮັບເງິນສົດຄົບຕາມຈຳນວນນີ້ ຢ່າຮັບຊ້ຳ")}</p><div className="mt-2 flex gap-2"><button type="button" onClick={()=>setCashTarget(null)} className="min-h-11 rounded-lg border px-3">{tr("กลับ","Back","ກັບ")}</button><button type="button" disabled={busy||cancelBusy} onClick={()=>void receiveExactCash()} className="min-h-11 rounded-lg bg-emerald-700 px-3 font-bold text-white">{tr("ยืนยันรับเงินจริง","Confirm cash received","ຢືນຢັນຮັບເງິນສົດ")}</button></div></div>:null}
  {notice?<p role="status" className="mt-2 rounded-lg bg-white p-3 text-sm font-semibold">{notice}</p>:null}
  {confirm&&data?.blockers.some(b=>b.order_id===confirm.order_id&&b.can_cancel)?<div role="alert" className="mt-3 rounded-lg border border-rose-300 bg-white p-3"><p>{tr("ยืนยันว่าร้านยังไม่ได้รับเงินจริงสำหรับบิลนี้ก่อนขอ PIN ผู้จัดการ","Confirm no funds were received before manager PIN approval.","ຢືນຢັນວ່າຮ້ານຍັງບໍ່ໄດ້ຮັບເງິນ ກ່ອນຂໍ PIN")}: <strong>{confirm.order_no}</strong></p><div className="mt-2 flex flex-wrap gap-2"><button type="button" onClick={()=>setConfirm(null)} className="min-h-11 rounded-lg border px-3">{tr("กลับ","Back","ກັບ")}</button><button type="button" disabled={busy||cancelBusy} onClick={()=>{setApproval(confirm);setConfirm(null);}} className="min-h-11 rounded-lg bg-rose-700 px-3 font-bold text-white">{tr("ยืนยันและขอ PIN","Confirm & request PIN","ຢືນຢັນ ແລະ ຂໍ PIN")}</button></div></div>:null}
  <PosManagerApprovalModal open={Boolean(approval)&&!cancelBusy} title={tr("ยืนยัน PIN เพื่อยกเลิกบิลค้าง","Manager PIN to cancel pending bill","ຢືນຢັນ PIN ເພື່ອຍົກເລີກບິນ")} action="cancel_bill" targetTable="orders" targetId={approval?.order_id??""} onClose={()=>setApproval(null)} onApproved={id=>void cancelApproved(id)} lang={lang==="en"?"en":"th"}/>
  {data&&data.count>0?<nav className="mt-3 flex flex-wrap items-center gap-2" aria-label="Pending bills pagination">
   <button type="button" disabled={busy||page<=1} onClick={()=>setPage(v=>v-1)} className="min-h-11 rounded-lg border bg-white px-3 disabled:opacity-40">{tr("ก่อนหน้า","Previous","ກ່ອນໜ້າ")}</button>
   <span>{page} / {Math.max(1,Math.ceil(data.count/data.size))}</span>
   <button type="button" disabled={busy||page*data.size>=data.count} onClick={()=>setPage(v=>v+1)} className="min-h-11 rounded-lg border bg-white px-3 disabled:opacity-40">{tr("ถัดไป","Next","ຖັດໄປ")}</button>
   <a href="/preview/pos/shift" className="inline-flex min-h-11 items-center rounded-lg bg-slate-900 px-3 text-white">{tr("กลับไปตรวจปิดกะ","Return to shift close","ກັບໄປປິດກະ")}</a>
  </nav>:null}
 </section>;
}
