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
   <svg viewBox="0 0 320 190" className="mx-auto h-40 w-64 max-w-full" aria-hidden="true">
    <defs>
     <linearGradient id="rwPrinterLid" x1="0" y1="0" x2=".65" y2="1"><stop stopColor="#64707c"/><stop offset=".35" stopColor="#343e48"/><stop offset="1" stopColor="#151b23"/></linearGradient>
     <linearGradient id="rwPrinterFace" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#39424b"/><stop offset=".3" stopColor="#222a32"/><stop offset="1" stopColor="#0f141a"/></linearGradient>
     <linearGradient id="rwPrinterSide" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#343e48"/><stop offset="1" stopColor="#11171e"/></linearGradient>
     <linearGradient id="rwPrinterPaper" x1="0" y1="0" x2=".2" y2="1"><stop stopColor="#fff"/><stop offset=".8" stopColor="#f8fafc"/><stop offset="1" stopColor="#cbd5e1"/></linearGradient>
     <radialGradient id="rwPrinterShadow"><stop stopColor="#0f172a" stopOpacity=".27"/><stop offset="1" stopColor="#0f172a" stopOpacity="0"/></radialGradient>
    </defs>
    <ellipse cx="159" cy="167" rx="133" ry="19" fill="url(#rwPrinterShadow)"/>
    <path d="M67 152v10q0 3 5 3h16v-13m132 0v10q0 3 5 3h15v-13" fill="#10151b"/>
    <path d="M47 83 78 48Q83 42 94 42H219Q232 42 241 51L274 83V139Q274 153 260 156L77 161Q47 161 47 143Z" fill="url(#rwPrinterSide)" stroke="#131a21" strokeWidth="1.5"/>
    <path d="M47 83 78 48Q83 42 94 42H219Q232 42 241 51L274 83 245 100 55 103Z" fill="url(#rwPrinterLid)" stroke="#252d36" strokeWidth="1.5"/>
    <path d="M54 94 242 94 242 146Q242 158 229 160H67Q47 160 47 143V86Z" fill="url(#rwPrinterFace)"/>
    <path d="M58 99H231M246 101 268 88M246 145 268 139" fill="none" stroke="#7b8794" strokeOpacity=".48" strokeWidth="1"/>
    <path d="M76 61H223L239 78H63Z" fill="#11171d" stroke="#7c8794" strokeWidth="1.2"/>
    <path d="M76 70H229L233 75H72Z" fill="#05080b"/>
    <path d="M100 72 105 29Q106 18 116 15L207 15 203 62 206 72Z" fill="url(#rwPrinterPaper)" stroke="#d2d9e0" strokeWidth="1"/>
    <path d="M116 26H190M116 35H179M116 47H192M116 54H185M116 61H166" stroke="#94a3b8" strokeWidth="2" strokeLinecap="round"/>
    <path d="M116 40H193" stroke="#cbd5e1" strokeDasharray="3 2"/>
    <rect x="65" y="111" width="163" height="29" rx="5" fill="#171e25" stroke="#47525e"/>
    <path d="M73 115H218" stroke="#58636e" strokeOpacity=".55"/>
    <circle cx="83" cy="125" r="5" fill="#102d22"/><circle cx="83" cy="125" r="3" fill="#42d993"/>
    <circle cx="99" cy="125" r="3" fill="#64748b"/>
    <rect x="187" y="118" width="31" height="14" rx="4" fill="#3b4651" stroke="#77818c" strokeWidth=".7"/>
    <path d="M194 123H211M197 127H208" stroke="#a4adb5" strokeWidth="1" strokeLinecap="round"/>
    <path d="M251 111 267 104M251 117 267 110M251 123 267 116M251 129 267 122" stroke="#10161c" strokeWidth="2" strokeLinecap="round"/>
    <path d="M65 152H224" stroke="#58616a" strokeOpacity=".5"/>
   </svg>
   <h3 className="text-xl font-extrabold leading-snug">{title}</h3>
   <p className="mt-2 text-sm leading-6 text-slate-500">{saving?(th?"กำลังยืนยันรายการขายกับระบบ":lo?"ກຳລັງຢືນຢັນລາຍການຂາຍ":"Confirming the sale"):(th?"กำลังรอการยืนยันจากคิวพิมพ์ Windows":lo?"ກຳລັງລໍຖ້າການຢືນຢັນຈາກ Windows":"Waiting for Windows spool acknowledgement")}</p>
   <div className="mx-auto mt-5 flex w-fit items-center gap-2"><span className="h-5 w-5 animate-spin rounded-full border-2 border-blue-100 border-t-blue-600 motion-reduce:animate-none" aria-hidden="true"/><span className="text-sm font-bold text-blue-700">{th?"กำลังดำเนินการ":lo?"ກຳລັງດຳເນີນການ":"Processing"}</span></div>
  </div>
 </div>;
}
