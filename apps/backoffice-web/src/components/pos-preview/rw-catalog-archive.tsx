"use client";
import {useEffect,useId,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {useRouter} from "next/navigation";
import {MAX_RW_ARCHIVE_PRODUCTS,parseRwArchiveCommand} from "@/lib/retail-wholesale/stock-toolbar";
type Item={id:string;name:string;sku:string|null;stock_on_hand_units?:number|null};
type Props={th:boolean;branchId:string;items:Item[];enabled:boolean;label:string;onSuccess?:()=>void};
export function RwCatalogArchive({th,branchId,items,enabled,label,onSuccess}:Props){
 const t=(a:string,b:string)=>th?a:b;
 const router=useRouter(),id=useId(),dialog=useRef<HTMLDialogElement>(null),running=useRef(false),request=useRef<string|null>(null);
 const [snapshot,setSnapshot]=useState<Item[]|null>(null),[pin,setPin]=useState(""),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const open=!!snapshot;
 const blocked=!!snapshot?.some(p=>p.stock_on_hand_units!==0);
 useEffect(()=>{if(!open)return;const el=dialog.current;if(el&&!el.open)el.showModal();return()=>{if(el?.open)el.close();};},[open]);
 function begin(){if(!enabled||!items.length||running.current)return;if(uncertain){setError(t("โปรดส่งคำขอเดิมซ้ำหรือตรวจสอบผลก่อน","Retry the same request or reconcile first."));return;}request.current=crypto.randomUUID();setSnapshot(items.map(p=>({...p})));setPin("");setError("");setNotice("");}
 function close(){if(running.current||uncertain)return;setSnapshot(null);setPin("");request.current=null;}
 async function save(e:React.FormEvent){
  e.preventDefault();
  if(running.current||!enabled||!snapshot||!request.current||(!uncertain&&blocked))return;
  let payload;try{payload=parseRwArchiveCommand({branchId,productIds:snapshot.map(p=>p.id),requestId:request.current,pin});}catch{setError(t("ตรวจสอบจำนวนรายการและ PIN","Check selected items and PIN."));return;}
  running.current=true;setBusy(true);setError("");
  try{
   const res=await fetch("/api/backoffice/rw-catalog/archive",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const body=await res.json().catch(()=>null);
   if(res.ok&&!body?.error&&body?.data?.archived_count===snapshot.length){setNotice(t("ลบสินค้าแล้ว ","Products archived: ")+snapshot.length);setUncertain(false);setSnapshot(null);request.current=null;onSuccess?.();router.refresh();return;}
   const code=body?.error?.code;
   const messages:Record<string,string>={RW_ARCHIVE_STOCK_REMAINS:t("ยังมีสต๊อกคงเหลือ กรุณาตรวจสอบก่อนลบ","Stock remains. Reconcile before deleting."),RW_ARCHIVE_ORDER_HISTORY:t("สินค้ามีประวัติขาย ต้องเก็บไว้สำหรับคืนสินค้าและบัญชี","Product has sales history and must remain available for returns and accounting."),RW_ARCHIVE_OPEN_ORDER:t("สินค้ามีรายการขายที่ยังไม่เสร็จ กรุณาจัดการก่อนลบ","Product is in an unfinished order."),RW_STOCK_MAPPING_REVIEW:t("ข้อมูลสต๊อกยังไม่สมบูรณ์","Stock mapping requires review."),RW_ARCHIVE_PRODUCT_NOT_FOUND:t("ไม่พบสินค้าบางรายการ กรุณาโหลดใหม่","Some products are unavailable. Refresh."),RW_STOCK_PIN_REJECTED:t("PIN ไม่ถูกต้องหรือไม่มีสิทธิ์","PIN rejected."),RW_STOCK_RATE_LIMIT:t("ยืนยัน PIN บ่อยเกินไป กรุณาลองใหม่ภายหลัง","Too many attempts. Retry later."),RW_FORBIDDEN:t("ไม่มีสิทธิ์ลบสินค้า","Access denied."),RW_BRANCH_SESSION_REQUIRED:t("กรุณาเข้าสู่สาขาที่ต้องการ","Switch to target branch."),RW_INVALID_ARCHIVE:t("รายการสินค้าไม่ถูกต้อง","Invalid selection.")};
   if(typeof code==="string"&&Object.hasOwn(messages,code))setError(messages[code]);else{setUncertain(true);setError(t("ยังยืนยันผลไม่ได้ กรุณาส่งคำขอเดิมซ้ำด้วย PIN เดิม","Outcome uncertain. Retry the same request with the same approver PIN."));}
  }catch{setUncertain(true);setError(t("การเชื่อมต่อขัดข้อง กรุณาส่งคำขอเดิมซ้ำ","Connection failed. Retry the same request."));}
  finally{running.current=false;setBusy(false);setPin("");}
 }
 return <div className="inline-flex flex-wrap items-center gap-1">
  <button type="button" disabled={!enabled||!items.length||items.length>MAX_RW_ARCHIVE_PRODUCTS||busy||open} title={items.length>MAX_RW_ARCHIVE_PRODUCTS?t("เลือกไม่เกิน 500 รายการต่อครั้ง","Select at most 500 items per operation"):undefined} onClick={begin} className="min-h-8 whitespace-nowrap rounded-lg border border-red-200 bg-white px-2 text-xs font-bold text-red-700 disabled:opacity-50">{label}</button>
  {notice&&<span role="status" className="text-xs text-emerald-700">{notice}</span>}
  {snapshot&&createPortal(<dialog ref={dialog} aria-labelledby={id} onCancel={e=>{e.preventDefault();close();}} className="m-auto w-[calc(100%-1rem)] max-w-lg rounded-2xl border bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/50"><form onSubmit={save} className="flex max-h-[90dvh] flex-col">
   <header className="border-b p-4"><h3 id={id} className="text-lg font-bold">{t("ยืนยันลบสินค้า","Confirm product deletion")} ({snapshot.length})</h3><p className="text-sm text-slate-600">{t("นำออกจากรายการขาย โดยเก็บประวัติเดิมไว้ ไม่ลบข้อมูลบัญชี","Remove from catalogue while retaining transaction history.")}</p></header>
   <main className="min-h-0 flex-1 space-y-3 overflow-auto p-4"><div className="max-h-48 overflow-auto rounded-lg border">{snapshot.map(p=><div key={p.id} className="flex justify-between gap-2 border-b p-2 text-sm"><span>{p.name}<small className="block text-slate-500">{p.sku}</small></span><span>{p.stock_on_hand_units??"—"} {t("ชิ้น","pcs")}</span></div>)}</div>
    {blocked&&!uncertain&&<p role="alert" className="text-sm text-red-700">{t("ลบได้เฉพาะสินค้าที่มีสต๊อกคงเหลือ 0 ชิ้นและตรวจสอบได้ กรุณาจัดการสต๊อกก่อน","Only verified zero-stock items can be deleted.")}</p>}
    <label className="grid gap-1 text-sm font-semibold">{t("PIN เจ้าของ/ผู้จัดการ","Owner/manager PIN")}<input type="password" name="rw-archive-pin" autoComplete="new-password" value={pin} maxLength={64} disabled={busy} onChange={e=>setPin(e.target.value)} className="min-h-11 rounded-lg border px-3"/></label>
    {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
   </main><footer className="flex justify-end gap-2 border-t p-3"><button type="button" disabled={busy||uncertain} onClick={close} className="min-h-10 rounded-lg border px-3">{t("ยกเลิก","Cancel")}</button><button type="submit" disabled={busy||!enabled||(!uncertain&&blocked)||pin.trim().length<4} className="min-h-10 rounded-lg bg-red-700 px-3 font-semibold text-white disabled:opacity-50">{busy?t("กำลังลบ","Deleting"):uncertain?t("ส่งคำขอเดิมซ้ำ","Retry same request"):t("ยืนยันลบ","Confirm delete")}</button></footer>
  </form></dialog>,document.body)}
 </div>;
}
