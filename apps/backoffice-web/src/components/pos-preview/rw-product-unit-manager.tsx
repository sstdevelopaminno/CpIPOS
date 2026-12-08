"use client";
import {useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {normalizeRwProductUnit,RW_DEFAULT_PRODUCT_UNITS} from "@/lib/retail-wholesale/product-units";
export function RwProductUnitManager({th,branchId,units}:{th:boolean;branchId:string;units:string[]}){
 const t=(a:string,b:string)=>th?a:b,router=useRouter(),dialog=useRef<HTMLDialogElement|null>(null),running=useRef(false);
 const [name,setName]=useState(""),[editing,setEditing]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function save(action:"create"|"rename"|"delete",oldName:string|null=null){
  if(running.current)return;const next=action==="delete"?null:normalizeRwProductUnit(name);
  if(action!=="delete"&&!next){setError(t("กรุณาระบุชื่อหน่วยที่ถูกต้อง","Enter a valid unit name."));return;}
  if(action==="delete"&&!window.confirm(t("ยืนยันลบหน่วย "+oldName+"?","Delete unit "+oldName+"?")))return;
  running.current=true;setBusy(true);setError("");
  try{const res=await fetch("/api/backoffice/rw-catalog/units",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({branchId,action,oldName,newName:next})});const j=await res.json();if(!res.ok||j.error)throw Error(j.error?.code??"RW_UNIT_UNAVAILABLE");setName("");setEditing(null);router.refresh();}
  catch(e){const code=e instanceof Error?e.message:"";setError(code==="RW_UNIT_IN_USE"?t("หน่วยนี้มีสินค้าอ้างอิงอยู่ กรุณาเปลี่ยนหน่วยสินค้าก่อน","Unit is referenced by products. Reassign products first."):code==="RW_UNIT_DUPLICATE"?t("มีหน่วยนี้แล้ว","Unit already exists."):t("ไม่สามารถบันทึกหน่วยได้","Unable to save unit."));}
  finally{running.current=false;setBusy(false);}
 }
 const builtin=new Set<string>(RW_DEFAULT_PRODUCT_UNITS);
 return <><button type="button" onClick={()=>{setError("");setName("");setEditing(null);dialog.current?.showModal();}} className="min-h-8 rounded-lg border border-violet-300 bg-violet-50 px-3 text-xs font-bold text-violet-900">{t("จัดการหน่วย","Manage units")}</button>
 <dialog ref={dialog} onCancel={e=>{if(busy)e.preventDefault();}} className="m-auto w-[min(94vw,480px)] max-h-[88dvh] rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-xl backdrop:bg-slate-900/50">
 <div className="flex items-center justify-between gap-2"><h3 className="text-lg font-bold">{t("จัดการหน่วยสินค้า","Manage product units")}</h3><button type="button" disabled={busy} onClick={()=>dialog.current?.close()} className="rounded border px-3 py-2">{t("ปิด","Close")}</button></div>
 <p className="my-2 text-xs text-slate-600">{t("หน่วยที่เพิ่มเองแก้ไขและลบได้เมื่อไม่มีสินค้าอ้างอิง ไม่แปลงยอดสต๊อก","Custom units can be edited/deleted when unreferenced; no stock conversion.")}</p>
 <form onSubmit={e=>{e.preventDefault();void save(editing?"rename":"create",editing);}} className="flex flex-wrap gap-2"><input aria-label={t("ชื่อหน่วย","Unit name")} value={name} maxLength={40} onChange={e=>setName(e.target.value)} disabled={busy} className="min-h-10 flex-1 rounded border px-3" placeholder={t("เช่น มัด / โหล","e.g. bundle / dozen")}/><button disabled={busy} className="rounded bg-blue-700 px-3 py-2 font-bold text-white">{editing?t("บันทึก","Save"):t("+ เพิ่มหน่วย","+ Add unit")}</button>{editing&&<button type="button" disabled={busy} onClick={()=>{setEditing(null);setName("");}} className="rounded border px-3">{t("ยกเลิก","Cancel")}</button>}</form>
 {error&&<p role="alert" className="my-2 text-sm text-red-700">{error}</p>}
 <ul className="mt-3 max-h-[45dvh] overflow-auto">{units.map(u=><li key={u} className="flex items-center justify-between gap-2 border-b p-2"><span>{u}</span>{builtin.has(u)?<span className="text-xs text-slate-500">{t("หน่วยพื้นฐาน","Default")}</span>:<div className="flex gap-2"><button type="button" disabled={busy} onClick={()=>{setEditing(u);setName(u);setError("");}} className="rounded border px-2 py-1">{t("แก้ไข","Edit")}</button><button type="button" disabled={busy} onClick={()=>void save("delete",u)} className="rounded border border-red-300 px-2 py-1 text-red-700">{t("ลบ","Delete")}</button></div>}</li>)}</ul></dialog></>;
}
