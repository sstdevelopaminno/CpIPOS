"use client";
import {useEffect,useId,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {useRouter} from "next/navigation";
import {parseRwBranchStockAdjustment,type RwBranchStockKind} from "@/lib/retail-wholesale/branch-stock-adjustment";
type Props={th:boolean;branchId:string;productId:string;name:string;stock:number|null;unitCost:number|null;enabled:boolean};
const field="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100";
export function RwBranchStockAdjustment({th,branchId,productId,name,stock,unitCost,enabled}:Props){
 const t=(a:string,b:string)=>th?a:b;
 const router=useRouter(),id=useId(),dialog=useRef<HTMLDialogElement>(null),running=useRef(false);
 const request=useRef<{id:string;fingerprint:string}|null>(null);
 const openingAllowed=stock===0&&unitCost===null,correctionAllowed=stock!==null&&unitCost!==null&&unitCost>0;
 const canAdjust=enabled&&(openingAllowed||correctionAllowed);
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [kind,setKind]=useState<RwBranchStockKind>("count_adjustment"),[direction,setDirection]=useState<"add"|"subtract">("add");
 const [quantity,setQuantity]=useState(""),[cost,setCost]=useState(""),[reason,setReason]=useState(""),[evidence,setEvidence]=useState(""),[pin,setPin]=useState("");
 useEffect(()=>{if(!open)return;const el=dialog.current;if(el&&!el.open)el.showModal();return()=>{if(el?.open)el.close();};},[open]);
 function begin(){
  if(!canAdjust)return;
  if(!uncertain){setKind(openingAllowed?"opening_balance":"count_adjustment");setDirection("add");setQuantity("");setCost("");setReason("");setEvidence("");setError("");setNotice("");request.current=null;}
  setPin("");setOpen(true);
 }
 function close(){if(running.current)return;setPin("");setOpen(false);}
 const delta=Number(quantity)*(kind==="count_adjustment"&&direction==="subtract"?-1:1);
 const nextQty=(stock??0)+delta;
 const locked=busy||uncertain;
 async function save(event:React.FormEvent){
  event.preventDefault();
  if(running.current||!canAdjust||(!uncertain&&((kind==="opening_balance"&&!openingAllowed)||(kind==="count_adjustment"&&!correctionAllowed))))return;
  if(!/^\d+$/.test(quantity)||!Number.isSafeInteger(delta)||delta===0||(!uncertain&&nextQty<0)){setError(t("ตรวจสอบจำนวนสินค้าให้ถูกต้อง","Check stock quantity."));return;}
  const command={branchId,productId,kind,delta,openingUnitCost:kind==="opening_balance"?cost:null,reason:reason.trim(),evidence:evidence.trim()};
  const fingerprint=JSON.stringify(command);
  if(uncertain&&request.current?.fingerprint!==fingerprint){setError(t("ต้องตรวจสอบรายการเดิมก่อนส่งใหม่","Reconcile the previous request before submitting again."));return;}
  if(request.current?.fingerprint!==fingerprint)request.current={id:crypto.randomUUID(),fingerprint};
  const pending=request.current;
  if(!pending)return;
  const payload={...command,requestId:pending.id,pin};
  try{parseRwBranchStockAdjustment(payload);}catch{setError(t("กรุณาตรวจสอบจำนวน ต้นทุน เหตุผล เลขอ้างอิง และ PIN","Check quantity, cost, reason, evidence and PIN."));return;}
  running.current=true;setBusy(true);setError("");
  try{
   const response=await fetch("/api/backoffice/rw-live-branch-stock",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const body=await response.json().catch(()=>null);
   if(response.ok&&!body?.error&&typeof body?.data?.movement_id==="string"&&typeof body?.data?.quantity_after==="number"){
    setNotice(t("บันทึกสต๊อกสำเร็จ คงเหลือ ","Stock recorded. Balance: ")+body.data.quantity_after);
    request.current=null;setUncertain(false);setOpen(false);router.refresh();return;
   }
   const code=body?.error?.code;
   const messages:Record<string,string>={
    RW_BRANCH_STOCK_NOT_ENABLED:t("ยังไม่สามารถปรับสต๊อกได้ในขณะนี้","Stock adjustment is currently unavailable."),
    RW_STOCK_PIN_REJECTED:t("PIN ไม่ถูกต้องหรือไม่มีสิทธิ์","PIN rejected."),
    RW_STOCK_RATE_LIMIT:t("ยืนยัน PIN บ่อยเกินไป กรุณาลองใหม่ภายหลัง","Too many attempts. Try again later."),
    RW_STOCK_PIN_UNAVAILABLE:t("ไม่สามารถตรวจสอบ PIN ได้","PIN verification unavailable."),
    RW_INSUFFICIENT_STOCK:t("จำนวนคงเหลือไม่เพียงพอ","Insufficient stock."),
    RW_OPENING_BALANCE_NOT_ALLOWED:t("สินค้านี้ไม่เข้าเงื่อนไขยอดยกมา กรุณาตรวจสอบประวัติสต๊อก","Opening balance is not permitted. Review history."),
    RW_STOCK_MAPPING_REVIEW:t("ต้องตรวจสอบการผูก SKU กับสต๊อกก่อน","Stock mapping requires review."),
    RW_STOCK_VALUATION_REVIEW:t("ต้องตรวจสอบต้นทุนและมูลค่าสต๊อกก่อน","Stock valuation requires review."),
    RW_STOCK_REQUEST_CONFLICT:t("คำขอซ้ำมีข้อมูลไม่ตรงกัน กรุณาตรวจสอบประวัติ","Request conflict. Review stock history."),
    RW_STOCK_PRODUCT_NOT_FOUND:t("ไม่พบสินค้าที่ใช้งานในสาขานี้","Active product not found."),
    RW_FORBIDDEN:t("ไม่มีสิทธิ์ปรับสต๊อก","Access denied."),
    RW_BRANCH_SESSION_REQUIRED:t("กรุณาเข้าสู่ POS ของสาขานี้","Sign in to this branch."),
    RW_INVALID_STOCK_ADJUSTMENT:t("ข้อมูลปรับสต๊อกไม่ถูกต้อง","Invalid adjustment.")
   };
   if(typeof code==="string"&&Object.hasOwn(messages,code)){
    setError(messages[code]);if(code==="RW_STOCK_REQUEST_CONFLICT")setUncertain(true);
   }else{setUncertain(true);setError(t("ยังยืนยันผลบันทึกไม่ได้ ให้ตรวจสอบประวัติหรือส่งคำขอเดิมซ้ำด้วย PIN เดิม ห้ามสร้างรายการใหม่","Outcome uncertain. Review history or retry the identical request with the same approver PIN; do not create a new adjustment."));}
  }catch{setUncertain(true);setError(t("การเชื่อมต่อขัดข้อง ห้ามสร้างรายการใหม่ ให้ตรวจสอบประวัติหรือส่งคำขอเดิมซ้ำ","Connection lost. Review history or retry the identical request, not a new adjustment."));}
  finally{running.current=false;setBusy(false);setPin("");}
 }
 return <div className="grid gap-1">
  <button type="button" disabled={!canAdjust} onClick={begin} title={!enabled?t("ยังไม่สามารถปรับสต๊อกได้ในขณะนี้","Stock adjustment is currently unavailable."):!canAdjust?t("ต้องตรวจสอบการผูก SKU หรือต้นทุนก่อน","Verify mapping or cost first."):undefined} className="min-h-8 whitespace-nowrap rounded-lg border border-blue-200 bg-blue-50 px-2 text-xs font-bold text-blue-800 disabled:opacity-50">{t("เพิ่ม/ตัดสต๊อก","Adjust stock")}</button>
  {notice&&<span role="status" className="text-[10px] text-emerald-700">{notice}</span>}
  {open&&createPortal(<dialog ref={dialog} aria-labelledby={id} onCancel={e=>{e.preventDefault();close();}} className="m-auto w-[calc(100%-1rem)] max-w-lg rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/50"><form onSubmit={save} className="flex max-h-[92dvh] min-h-0 flex-col">
   <header className="shrink-0 border-b p-4"><h3 id={id} className="text-lg font-extrabold">{t("ปรับสต๊อกสินค้า","Branch stock adjustment")}</h3><p className="text-sm">{name}</p><p className="mt-1 text-xs text-slate-600">{t("คงเหลือ","Current balance")}: {stock??"—"} · {t("ต้นทุนเฉลี่ย","Average cost")}: {unitCost??"—"}</p></header>
   <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
    <p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-700">{t("ยอดยกมาและการตรวจนับเท่านั้น ไม่ใช่ใบรับซื้อสินค้า ไม่บันทึกบัญชีอัตโนมัติ","Opening balance and count corrections only; not a purchase receipt or automatic GL posting.")}</p>
    <label className="grid gap-1 text-sm font-semibold">{t("ประเภท","Type")}<select value={kind} disabled={locked} onChange={e=>setKind(e.target.value as RwBranchStockKind)} className={field}>{openingAllowed&&<option value="opening_balance">{t("ยอดสต๊อกยกมา","Opening balance")}</option>}{correctionAllowed&&<option value="count_adjustment">{t("ปรับยอดจากการตรวจนับ","Count correction")}</option>}</select></label>
    {kind==="count_adjustment"&&<div className="grid grid-cols-2 gap-2"><button type="button" disabled={locked} aria-pressed={direction==="add"} onClick={()=>setDirection("add")} className="min-h-11 rounded-lg border border-emerald-300 px-2 font-semibold text-emerald-800 aria-pressed:bg-emerald-100">+ {t("เพิ่มสต๊อก","Add")}</button><button type="button" disabled={locked} aria-pressed={direction==="subtract"} onClick={()=>setDirection("subtract")} className="min-h-11 rounded-lg border border-red-300 px-2 font-semibold text-red-800 aria-pressed:bg-red-100">− {t("ตัดสต๊อก","Subtract")}</button></div>}
    <label className="grid gap-1 text-sm font-semibold">{t("จำนวน (ชิ้น)","Quantity (pieces)")}<input value={quantity} onChange={e=>setQuantity(e.target.value)} inputMode="numeric" maxLength={9} disabled={locked} className={field}/></label>
    {kind==="opening_balance"&&<label className="grid gap-1 text-sm font-semibold">{t("ต้นทุนยกมาต่อชิ้น (บาท)","Opening unit cost (THB)")}<input value={cost} onChange={e=>setCost(e.target.value)} inputMode="decimal" disabled={locked} className={field}/></label>}
    {!uncertain&&quantity&&Number.isSafeInteger(delta)&&<p className="text-sm font-semibold">{t("ยอดหลังปรับโดยประมาณ","Estimated balance after adjustment")}: {nextQty}</p>}
    <label className="grid gap-1 text-sm font-semibold">{t("เหตุผล","Reason")}<textarea value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} disabled={locked} className={field}/></label>
    <label className="grid gap-1 text-sm font-semibold">{t("เลขอ้างอิงหลักฐานตรวจนับ/ยอดยกมา","Count/opening evidence reference")}<input value={evidence} onChange={e=>setEvidence(e.target.value)} maxLength={120} disabled={locked} className={field}/></label>
    <label className="grid gap-1 text-sm font-semibold">{t("PIN เจ้าของ/ผู้จัดการ","Owner/manager PIN")}<input type="password" value={pin} onChange={e=>setPin(e.target.value)} autoComplete="off" maxLength={64} disabled={busy} className={field}/></label>
    {error&&<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2 text-sm text-red-800">{error}</p>}
   </div>
   <footer className="flex shrink-0 justify-end gap-2 border-t p-3"><button type="button" disabled={busy} onClick={close} className="min-h-11 rounded-lg border px-3 text-sm">{t("ปิด","Close")}</button><button type="submit" disabled={busy||!canAdjust} className="min-h-11 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white disabled:opacity-50">{busy?t("กำลังบันทึก","Saving"):uncertain?t("ส่งคำขอเดิมซ้ำ","Retry same request"):t("ยืนยันปรับสต๊อก","Confirm adjustment")}</button></footer>
  </form></dialog>,document.body)}
 </div>;
}
