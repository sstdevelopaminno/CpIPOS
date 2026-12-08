"use client";
import {useEffect,useState} from "react";
import {RW_WINDOWS_DOCUMENT_RESULT_EVENT,readRwDocumentResult,rememberRwDocumentResult,type RwDocumentResult} from "@/lib/printing/rw-checkout-print-progress";
export function useRwDocumentResults(enabled:boolean){
 const [results,setResults]=useState<RwDocumentResult[]>([]);
 useEffect(()=>{
  if(!enabled)return;
  function onResult(event:Event){const result=readRwDocumentResult((event as CustomEvent<unknown>).detail,Date.now());if(result)setResults(old=>rememberRwDocumentResult(old,result));}
  window.addEventListener(RW_WINDOWS_DOCUMENT_RESULT_EVENT,onResult);
  return()=>window.removeEventListener(RW_WINDOWS_DOCUMENT_RESULT_EVENT,onResult);
 },[enabled]);
 return results;
}
export function useRwPrintDeadline(key:string|null){
 const [expired,setExpired]=useState<string|null>(null);
 useEffect(()=>{if(!key)return;const timer=window.setTimeout(()=>setExpired(key),12000);return()=>window.clearTimeout(timer);},[key]);
 return key!==null&&expired===key;
}
export function RwCheckoutPrintProgress({lang,document,saving=false}:{lang:"th"|"en"|"lo";document:"receipt"|"notice";saving?:boolean}){
 const th=lang==="th",lo=lang==="lo";
 const title=saving?(th?"กำลังบันทึกการชำระเงิน":lo?"ກຳລັງບັນທຶກການຊຳລະ":"Saving payment"):document==="receipt"?(th?"กำลังสั่งพิมพ์ใบเสร็จ":lo?"ກຳລັງພິມໃບຮັບເງິນ":"Sending receipt to printer"):(th?"กำลังสั่งพิมพ์ใบแจ้งชำระเงิน":lo?"ກຳລັງພິມໃບແຈ້ງຊຳລະ":"Sending payment notice to printer");
 return <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-slate-950/55 p-4" role="status" aria-live="polite" data-rw-print-progress={document}>
  <div className="w-full max-w-[360px] rounded-[24px] border border-slate-200 bg-white px-6 pb-6 pt-4 text-center text-slate-900 shadow-2xl">
   <svg viewBox="0 0 280 166" className="mx-auto h-36 w-60 max-w-full" aria-hidden="true">
    <defs><linearGradient id="rwPrinterTop" x1="0" y1="0" x2=".8" y2="1"><stop stopColor="#64748b"/><stop offset="1" stopColor="#263448"/></linearGradient><linearGradient id="rwPrinterFront" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#334155"/><stop offset="1" stopColor="#0f172a"/></linearGradient></defs>
    <ellipse cx="140" cy="149" rx="104" ry="10" fill="#cbd5e1" opacity=".65"/>
    <path d="M44 72 67 40Q72 34 83 34H208Q222 34 229 46L242 76V132Q242 144 229 144H57Q42 144 42 131Z" fill="url(#rwPrinterFront)" stroke="#0f172a" strokeWidth="2"/>
    <path d="M44 72 67 40Q72 34 83 34H208Q222 34 229 46L242 76H44Z" fill="url(#rwPrinterTop)"/>
    <path d="M71 51H214L223 68H61Z" fill="#101827" stroke="#94a3b8" strokeWidth="1.5"/>
    <path d="M91 62V15L184 15V62Z" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="1.5"/>
    <path d="M103 27H172M103 36H156M103 45H172M103 54H142" stroke="#94a3b8" strokeWidth="2.5" strokeLinecap="round"/>
    <path d="M47 80H237M50 123H234" stroke="#64748b" opacity=".65"/>
    <rect x="57" y="91" width="166" height="26" rx="6" fill="#1e293b" stroke="#475569"/>
    <circle cx="75" cy="104" r="4.5" fill="#22c55e"/><circle cx="90" cy="104" r="3" fill="#64748b"/><rect x="184" y="98" width="25" height="12" rx="4" fill="#475569" stroke="#94a3b8"/>
   </svg>
   <h3 className="text-xl font-extrabold leading-snug">{title}</h3>
   <p className="mt-2 text-sm leading-6 text-slate-500">{saving?(th?"กำลังยืนยันรายการขายกับระบบ":lo?"ກຳລັງຢືນຢັນລາຍການຂາຍ":"Confirming the sale"):(th?"กำลังรอการยืนยันจากคิวพิมพ์ Windows":lo?"ກຳລັງລໍຖ້າການຢືນຢັນຈາກ Windows":"Waiting for Windows spool acknowledgement")}</p>
   <div className="mx-auto mt-5 flex w-fit items-center gap-2"><span className="h-5 w-5 animate-spin rounded-full border-2 border-blue-100 border-t-blue-600 motion-reduce:animate-none" aria-hidden="true"/><span className="text-sm font-bold text-blue-700">{th?"กำลังดำเนินการ":lo?"ກຳລັງດຳເນີນການ":"Processing"}</span></div>
  </div>
 </div>;
}
