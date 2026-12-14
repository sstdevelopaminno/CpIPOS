"use client";
import {useId,useRef} from "react";
import Image from "next/image";
type Props={th:boolean;branchName:string;unavailableReason?:string;qrImage?:string;url?:string;standalone?:boolean;portrait?:boolean};
export function RwMobileCountQrDialog({th,branchName,unavailableReason,qrImage,url,standalone,portrait=false}:Props){
 const ref=useRef<HTMLDialogElement>(null);
 const trigger=useRef<HTMLButtonElement>(null);
 const titleId=useId();
 const label=portrait?(th?"QR สินค้า / สต๊อกมือถือ":"Mobile inventory QR"):(th?"QR ตรวจนับสาขา":"Branch count QR");
 const ready=!unavailableReason&&!!qrImage&&!!url;
 return <>
 <button ref={trigger} type="button" aria-haspopup="dialog" onClick={()=>{if(ref.current&&!ref.current.open)ref.current.showModal();}} className="inline-flex min-h-10 max-w-full items-center justify-center gap-2 rounded-xl border border-blue-300 bg-white px-3 py-2 text-sm font-bold text-blue-800 hover:bg-blue-50">
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4 shrink-0"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h4v4h-4m-3-4v4"/></svg>
  <span>{label}</span>
 </button>
 <dialog ref={ref} aria-labelledby={titleId} onClose={()=>trigger.current?.focus()} onClick={e=>{if(e.target===e.currentTarget)ref.current?.close();}} className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/55">
  <div className="space-y-4 p-5">
   <header className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3"><div><h2 id={titleId} className="text-lg font-extrabold">{label}</h2><p className="mt-1 text-sm text-slate-600">{branchName}</p></div><button type="button" autoFocus onClick={()=>ref.current?.close()} className="min-h-10 shrink-0 rounded-lg border border-slate-300 px-3 text-sm font-semibold">{th?"ปิด":"Close"}</button></header>
   {ready?<><div className="flex justify-center rounded-xl border border-slate-200 bg-white p-2"><Image src={qrImage!} width={280} height={280} unoptimized alt={portrait?label:th?"QR เปิดหน้าตรวจนับประจำสาขา":"Branch stock count QR"} className="h-auto max-w-full"/></div>
   <p className="text-sm text-slate-600">{portrait?(th?"ใช้กล้องมือถือสแกน QR แล้วเปิดลิงก์ด้วย Chrome เข้าสู่ระบบด้วยบัญชีเจ้าของร้านหรือผู้จัดการ ตรวจชื่อสาขาบนมือถือก่อนบันทึกสต๊อก":"Scan with your phone and open in Chrome. Sign in as owner or manager and check the active branch before saving stock."):standalone?(th?"สแกนแล้วใส่รหัสพนักงานและ PIN ของสาขานี้ QR ไม่ใช่รหัสผ่าน":"Scan, then sign in with this branch’s employee code and PIN. QR is not a credential."):(th?"สแกนแล้วเข้าสู่ระบบด้วยบัญชีเจ้าของร้านหรือผู้จัดการของสาขานี้ QR ไม่ใช่รหัสผ่าน":"Scan and sign in as this branch’s owner or manager. QR is not a credential.")}</p>
   <a className="block rounded-xl bg-blue-700 p-3 text-center text-sm font-bold text-white" href={url} target="_blank" rel="noopener noreferrer">{portrait?(th?"เปิดหน้าสต๊อกมือถือ":"Open mobile inventory"):th?"เปิดหน้าจัดการสต๊อก":"Open stock management"}</a></>:<div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><p className="font-bold">{th?"ยังไม่พร้อมใช้งาน":"Unavailable"}</p><p className="mt-2">{unavailableReason??(th?"ยังไม่สามารถสร้าง QR ได้":"QR generation is unavailable.")}</p></div>}
  </div>
 </dialog></>;
}
