"use client";
import {useCallback,useEffect,useState} from "react";
import type {Language} from "@/lib/i18n";
type Pending={id:string;order_no:string;status:string;created_at:string;total:number|string;paid_total:number|string|null;has_payment_records:boolean;currency_code:string|null;currency_verified:boolean};
type Snapshot={count:number;page:number;size:number;shift_id:string;cutoff_at:string;overdue:boolean;currency:string;records:Pending[]};

/** Diagnostic step for recovery, not a financial mutation surface. */
export function PosOpticalPendingRecovery({lang}:{lang:Language}){
 const th=lang!=="en";
 const [data,setData]=useState<Snapshot|null>(null);
 const [page,setPage]=useState(0);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [refresh,setRefresh]=useState(0);
 const [selected,setSelected]=useState<string|null>(null);
 const retry=useCallback(()=>setRefresh(n=>n+1),[]);
 useEffect(()=>{
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),10000);
  let active=true;
  setBusy(true);setError("");setData(null);setSelected(null);
  void (async()=>{
   try{
    const res=await fetch("/api/pos/optical/pending-recovery?page="+page,{credentials:"include",cache:"no-store",signal:controller.signal});
    const json=await res.json();
    if(!res.ok||!json.data||!Array.isArray(json.data.records))throw Error(json.error?.code??"pending_check_failed");
    if(active){
      const lastPage=Math.max(0,Math.ceil(json.data.count/json.data.size)-1);
      if(page>lastPage){setPage(lastPage);return;}
      setData(json.data);
    }
   }catch{if(active)setError(th?"ตรวจสอบบิลค้างไม่ได้ กรุณาลองอีกครั้ง":"Unable to verify pending bills. Retry.");}
   finally{clearTimeout(timer);if(active)setBusy(false);}
  })();
  return()=>{active=false;clearTimeout(timer);controller.abort();};
 },[page,refresh,th]);
 const money=(v:number|string|null,currency:string|null)=>v===null?"—":new Intl.NumberFormat(th?"th-TH":"en-US",{maximumFractionDigits:2}).format(Number(v))+" "+(currency??(th?"ไม่ทราบสกุลเงิน":"Unknown currency"));
 return <section className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
   <div className="flex flex-wrap items-center justify-between gap-2">
    <div><h2 className="font-bold text-slate-900">{th?"บิลขายค้างในกะปัจจุบัน":"Pending retail bills in current shift"}</h2>
    <p className="text-sm text-slate-700">{th?"แยกจากใบสั่งตัดแว่นและเงินมัดจำ • ตรวจสอบหลักฐานก่อนรับเงินหรือยกเลิก":"Separate from work orders and deposits • verify tender before resolving."}</p></div>
    <button type="button" disabled={busy} onClick={retry} className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-bold disabled:opacity-50">{th?"ตรวจสอบอีกครั้ง":"Refresh"}</button>
   </div>
   {busy?<p role="status" className="mt-2 text-sm">{th?"กำลังตรวจสอบ...":"Checking..."}</p>:null}
   {error?<p role="alert" className="mt-2 text-sm text-red-700">{error}</p>:null}
   {data?<div className="mt-3 space-y-2">
     <p className="text-sm font-semibold">{th?"จำนวนบิลค้าง":"Pending bills"}: {data.count}</p>
     {data.overdue?<p className="text-sm text-red-800">{th?"กะเกินวันทำการ: ต้องตรวจสอบกับผู้จัดการ ห้ามบันทึกการชำระย้อนหลังโดยไม่มีหลักฐาน":"Overdue shift: manager reconciliation required; never backdate an unverified payment."}</p>:null}
     {data.records.map(row=><div key={row.id} className="rounded-lg border border-amber-200 bg-white p-3 text-sm">
       <div className="flex flex-wrap items-center justify-between gap-2"><strong>{row.order_no} · {row.status}</strong><strong>{money(row.total,row.currency_code)}</strong><button type="button" onClick={()=>setSelected(v=>v===row.id?null:row.id)} className="rounded border px-2 py-1">{th?"ตรวจสอบบิล":"Inspect bill"}</button></div>
       {!row.currency_verified?<p className="mt-1 text-amber-800">{th?"สกุลเงินเดิมไม่ตรงกับนโยบายปัจจุบันหรือยังไม่ยืนยัน":"Stored currency differs from current policy or is unverified."}</p>:null}
       {selected===row.id?<div className="mt-2 space-y-1 text-slate-700">
         <p>{th?"ยอดที่บันทึกชำระ":"Recorded paid"}: {money(row.paid_total,row.currency_code)}</p>
         <p>{row.has_payment_records?(th?"พบรายการรับเงิน ต้องกระทบยอด":"Payment evidence exists; reconciliation required"):(th?"ไม่พบรายการรับเงินในระบบ (ไม่ใช่หลักฐานว่าไม่ได้รับเงินจริง)":"No recorded payment; external tender remains unknown.")}</p>
         {!row.currency_verified?<p>{th?"สกุลเงินบนบิลยังไม่ยืนยันจากข้อมูลเดิม":"Historical order currency is not verified."}</p>:null}
         <p className="font-medium">{th?"การรับชำระซ้ำและยกเลิกจากหน้านี้ยังไม่เปิดใช้ จนกว่าระบบธุรกรรมจะผ่านการตรวจรับ":"Retry and cancellation remain disabled until transaction recovery is verified."}</p>
       </div>:null}
     </div>)}
     {page>0||data.count>data.size?<div className="flex gap-2"><button type="button" disabled={page===0} onClick={()=>setPage(p=>Math.max(0,p-1))} className="rounded border px-3 py-1 disabled:opacity-40">{th?"ก่อนหน้า":"Previous"}</button><span>{page+1}</span><button type="button" disabled={(page+1)*data.size>=data.count} onClick={()=>setPage(p=>p+1)} className="rounded border px-3 py-1 disabled:opacity-40">{th?"ถัดไป":"Next"}</button></div>:null}
   </div>:null}
 </section>;
}
