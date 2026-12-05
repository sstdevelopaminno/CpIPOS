"use client";
import {useEffect,useState} from "react";
import type {Language} from "@/lib/i18n";
import {shiftBillRecoveryHref} from "@/lib/pos-shift-bill-recovery";
import {formatSalesMoney} from "@/lib/pos-money";
type Blocker={order_id:string;order_no:string;status:string;total:number|null;created_at:string;paid_total:number|null;payment_evidence:boolean;can_cancel:boolean};
type Pending={shift_id:string;count:number;page:number;size:number;blockers:Blocker[]};
export function OpticalPendingBillsPanel({lang,recovery,onVerified}:{lang:Language;recovery:{shiftId:string;orderId:string}|null;onVerified:(data:Pending|null)=>void}){
 const [page,setPage]=useState(1),[revision,setRevision]=useState(0),[data,setData]=useState<Pending|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState("");
 const tr=(th:string,en:string,lo:string)=>lang==="th"?th:lang==="lo"?lo:en;
 useEffect(()=>{
  const c=new AbortController();
  const timeout=window.setTimeout(()=>c.abort(),10000);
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
   finally{if(!c.signal.aborted)setBusy(false);}
  })();
  return()=>{window.clearTimeout(timeout);c.abort();};
 },[page,revision,onVerified]);
 useEffect(()=>{
  const refresh=()=>setRevision(v=>v+1);
  window.addEventListener("cpipos-pos-alerts-refresh",refresh);
  return()=>window.removeEventListener("cpipos-pos-alerts-refresh",refresh);
 },[]);
 // A bounded request timeout remains visible, never misreported as zero bills.
 useEffect(()=>{if(!busy)return;const timer=window.setTimeout(()=>{setBusy(false);setError("TIMEOUT");},11000);return()=>window.clearTimeout(timer);},[busy,page,revision]);
 return <section id="optical-pending-bills" data-testid="optical-pending-bills" className="mb-4 min-w-0 rounded-xl border border-amber-300 bg-amber-50 p-3">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <h2 className="font-bold text-amber-950">{tr("บิลขายค้างในกะปัจจุบัน","Pending sales in current shift","ບິນຂາຍຄ້າງໃນກະປັດຈຸບັນ")} {data?data.count:""}</h2>
   <button type="button" disabled={busy} onClick={()=>setRevision(v=>v+1)} className="min-h-11 rounded-lg border border-amber-400 bg-white px-3 font-semibold disabled:opacity-50">{tr("ตรวจสอบใหม่","Refresh","ກວດສອບໃໝ່")}</button>
  </div>
  <p className="text-xs text-amber-900">{tr("รายการจาก Server ไม่ใช่ตะกร้าหรือบิลพักในเครื่อง ไม่รวมใบงานมัดจำ Optical","Server orders, not the local cart or held bills. Optical deposits are separate.","ລາຍການຈາກ Server ບໍ່ແມ່ນກະຕ່າ ຫຼື ບິນພັກ; ໃບມັດຈຳແຍກຕ່າງຫາກ")}</p>
  {busy?<p role="status" className="p-3">{tr("กำลังตรวจสอบ...","Checking...","ກຳລັງກວດສອບ...")}</p>:null}
  {error?<p role="alert" className="p-2 text-sm text-rose-800">{error==="NO_SHIFT"?tr("ไม่มีกะเปิด","No active shift","ບໍ່ມີກະເປີດ"):tr("ยังยืนยันบิลค้างไม่ได้ กรุณาตรวจสอบใหม่","Unable to verify pending bills. Retry.","ກວດສອບບິນຄ້າງບໍ່ໄດ້ ກະລຸນາລອງໃໝ່")}</p>:null}
  {data&&data.count===0?<p role="status" className="p-2 font-semibold text-emerald-800">{tr("ไม่พบบิลขายค้างในกะนี้","No pending sales in this shift","ບໍ່ມີບິນຂາຍຄ້າງ")}</p>:null}
  {data?.blockers.map(b=>{
   const link=shiftBillRecoveryHref(data.shift_id,b.order_id);
   const selected=recovery?.shiftId===data.shift_id&&recovery.orderId===b.order_id;
   return <article key={b.order_id} className={"mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white p-3 "+(selected?"border-blue-500":"border-amber-200")}>
    <div className="min-w-0"><strong className="break-all">{b.order_no} · {b.total===null?"—":formatSalesMoney(Number(b.total),"LAK")}</strong>
     <p className="text-xs">{b.status} · {tr("รับเงินที่บันทึก","Recorded paid","ຍອດຮັບເງິນ")}: {formatSalesMoney(Number(b.paid_total??0),"LAK")}</p>
     <p className="text-xs text-amber-900">{b.payment_evidence?tr("พบหลักฐาน/สถานะการรับเงิน ต้องตรวจสอบก่อน","Payment evidence exists; reconcile first","ພົບຫຼັກຖານຊຳລະ ຕ້ອງກວດສອບ"):tr("ไม่พบหลักฐานรับเงินในระบบ ต้องยืนยันกับผู้จัดการ","No recorded payment evidence; verify with manager","ບໍ່ພົບຫຼັກຖານຮັບເງິນ ກວດສອບກັບຜູ້ຈັດການ")}</p>
    </div>
    {link&&!selected?<a href={link} className="inline-flex min-h-11 items-center rounded-lg border border-blue-300 px-3 font-semibold text-blue-800">{tr("ตรวจสอบบิล","Inspect bill","ກວດສອບບິນ")}</a>:null}
   </article>;
  })}
  {data&&data.count>0?<nav className="mt-3 flex flex-wrap items-center gap-2" aria-label="Pending bills pagination">
   <button type="button" disabled={busy||page<=1} onClick={()=>setPage(v=>v-1)} className="min-h-11 rounded-lg border bg-white px-3 disabled:opacity-40">{tr("ก่อนหน้า","Previous","ກ່ອນໜ້າ")}</button>
   <span>{page} / {Math.max(1,Math.ceil(data.count/data.size))}</span>
   <button type="button" disabled={busy||page*data.size>=data.count} onClick={()=>setPage(v=>v+1)} className="min-h-11 rounded-lg border bg-white px-3 disabled:opacity-40">{tr("ถัดไป","Next","ຖັດໄປ")}</button>
   <a href="/preview/pos/shift" className="inline-flex min-h-11 items-center rounded-lg bg-slate-900 px-3 text-white">{tr("กลับไปตรวจปิดกะ","Return to shift close","ກັບໄປປິດກະ")}</a>
  </nav>:null}
 </section>;
}
