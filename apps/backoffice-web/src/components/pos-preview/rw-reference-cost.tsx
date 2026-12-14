"use client";
import {useEffect,useId,useMemo,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {useRouter} from "next/navigation";
import {parseRwReferenceCost,rwStockSearch} from "@/lib/retail-wholesale/stock-toolbar";
type Item={id:string;sku:string|null;name:string;is_active:boolean;price:number;updated_at?:string;rw_cost?:number|null;rw_reference_cost?:number|null;rw_online_price?:number|null;rw_wholesale_price?:number|null;special_price?:number|null};
type Props={th:boolean;branchId:string;products:Item[];enabled:boolean};
export function RwReferenceCost({th,branchId,products,enabled}:Props){
 const t=(a:string,b:string)=>th?a:b;
 const id=useId(),router=useRouter(),dialog=useRef<HTMLDialogElement>(null),search=useRef<HTMLInputElement>(null),costInput=useRef<HTMLInputElement>(null),running=useRef(false),request=useRef<{id:string;fingerprint:string}|null>(null);
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[query,setQuery]=useState(""),[selected,setSelected]=useState<Item|null>(null),[cost,setCost]=useState(""),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const matches=useMemo(()=>rwStockSearch(products,query),[products,query]),locked=busy||uncertain;
 const field="min-h-11 w-full rounded-lg border border-slate-300 px-3 text-sm disabled:bg-slate-100";
 useEffect(()=>{if(!open)return;const el=dialog.current;if(el&&!el.open){el.showModal();search.current?.focus();}return()=>{if(el?.open)el.close();};},[open]);
 function choose(p:Item){if(running.current||uncertain)return;setSelected(p);setQuery(p.sku??p.name);setCost(p.rw_reference_cost==null?"":String(p.rw_reference_cost));setError("");request.current=null;}
 useEffect(()=>{if(open&&selected&&!uncertain)costInput.current?.focus();},[open,selected,uncertain]);
 useEffect(()=>{if(!open||selected||locked||!matches.exact)return;const p=matches.exact;const timer=setTimeout(()=>choose(p),180);return()=>clearTimeout(timer);},[open,selected,locked,matches.exact]); // eslint-disable-line react-hooks/exhaustive-deps
 function begin(){if(!enabled)return;if(!uncertain){setQuery("");setSelected(null);setCost("");setError("");setNotice("");request.current=null;}setOpen(true);}
 function close(){if(!running.current)setOpen(false);}
 async function save(e:React.FormEvent){
  e.preventDefault();if(!enabled||running.current||!selected?.updated_at)return;
  const command={branchId,productId:selected.id,expectedUpdatedAt:selected.updated_at,cost};
  const fingerprint=JSON.stringify(command);
  if(uncertain&&request.current?.fingerprint!==fingerprint)return;
  if(request.current?.fingerprint!==fingerprint)request.current={id:crypto.randomUUID(),fingerprint};
  const payload={...command,requestId:request.current.id};
  try{parseRwReferenceCost(payload);}catch{setError(t("กรุณากรอกต้นทุนเป็นตัวเลขไม่ติดลบ ทศนิยมไม่เกิน 2 ตำแหน่ง","Enter a nonnegative cost with up to two decimal places."));return;}
  running.current=true;setBusy(true);setError("");
  try{
   const response=await fetch("/api/backoffice/rw-catalog/reference-cost",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const body=await response.json().catch(()=>null);
   if(response.ok&&body?.data?.product_id===selected.id&&Number(body.data.reference_cost)===Number(cost)){request.current=null;setUncertain(false);setNotice(t("บันทึกต้นทุนอ้างอิงสำเร็จ","Reference cost saved."));setOpen(false);router.refresh();return;}
   const code=body?.error?.code;
   if(code==="RW_COST_PRODUCT_CONFLICT"&&!uncertain){setError(t("ข้อมูลสินค้าถูกแก้ไข กรุณาปิดและโหลดรายการใหม่","Product changed. Close and refresh."));router.refresh();}
   else if(["RW_FORBIDDEN","RW_BRANCH_SESSION_REQUIRED","RW_INVALID_REFERENCE_COST"].includes(code)&&!uncertain)setError(t("ไม่สามารถบันทึกได้ กรุณาตรวจสอบสิทธิ์และข้อมูล","Check permissions and input."));
   else{setUncertain(true);setError(t("ยังยืนยันผลไม่ได้ ให้ส่งคำขอเดิมซ้ำ ห้ามแก้ไขรายการใหม่","Outcome uncertain. Retry the same request."));}
  }catch{setUncertain(true);setError(t("การเชื่อมต่อขัดข้อง ให้ส่งคำขอเดิมซ้ำ","Connection lost. Retry the same request."));}
  finally{running.current=false;setBusy(false);}
 }
 const prices=selected?[{name:t("หน้าร้าน","Store"),value:selected.price},{name:t("ออนไลน์","Online"),value:selected.rw_online_price},{name:t("พิเศษ","Special"),value:selected.special_price},{name:t("ขายส่ง","Wholesale"),value:selected.rw_wholesale_price}]:[];
 const validCost=/^\d{1,10}(?:\.\d{1,2})?$/.test(cost);
 return <div className="grid gap-1"><button data-rw-key="R" aria-keyshortcuts="R" type="button" disabled={!enabled||!products.length} onClick={begin} className="min-h-8 rounded-lg border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-800 disabled:opacity-50">{t("ต้นทุนสินค้า","Product cost")}<kbd aria-hidden="true" className="ml-1.5 rounded border border-current px-1 text-xs">R</kbd></button>{notice&&<span role="status" className="text-xs text-emerald-700">{notice}</span>}
 {open&&createPortal(<dialog ref={dialog} aria-labelledby={id} onCancel={e=>{e.preventDefault();close();}} className="m-auto w-[calc(100%-1rem)] max-w-lg rounded-2xl border bg-white p-0 shadow-xl backdrop:bg-slate-900/50"><form onSubmit={save} className="flex max-h-[90dvh] flex-col"><header className="border-b p-4"><h3 id={id} className="text-lg font-bold">{t("จัดการต้นทุนสินค้า","Manage product cost")}</h3></header><div className="min-h-0 flex-1 space-y-3 overflow-auto p-4">
 <label className="grid gap-1 text-sm font-semibold">{t("สแกนบาร์โค้ด / ค้นหาชื่อสินค้า","Scan barcode / search name")}<input ref={search} value={query} autoComplete="off" disabled={locked} className={field} onChange={e=>{setQuery(e.target.value);setSelected(null);}} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();const p=matches.exact??(!/^\d+$/.test(query.normalize("NFKC").trim())&&matches.items.length===1?matches.items[0]:null);if(p)choose(p);}}}/></label>
 {!selected&&<div className="max-h-40 overflow-auto">{matches.items.map(p=><button type="button" key={p.id} onClick={()=>choose(p)} className="block w-full rounded border p-2 text-left text-sm">{p.name} · {p.sku}</button>)}</div>}
 {selected&&<><div className="rounded-lg bg-slate-50 p-3 text-sm"><strong>{selected.name}</strong><p>{t("ต้นทุนเฉลี่ยสต๊อก","Inventory average cost")}: {selected.rw_cost??"—"}</p><p>{t("ต้นทุนอ้างอิงเดิม","Previous reference cost")}: {selected.rw_reference_cost??"—"}</p></div>
 <label className="grid gap-1 text-sm font-semibold">{t("ต้นทุนอ้างอิงต่อชิ้น (บาท)","Reference cost per unit (THB)")}<input ref={costInput} value={cost} inputMode="decimal" disabled={locked} className={field} onChange={e=>setCost(e.target.value)}/></label>
 <p className="text-xs text-slate-600">{t("ใช้ประเมินกำไร ไม่เปลี่ยนต้นทุนเฉลี่ย มูลค่าสต๊อก หรือบัญชีย้อนหลัง","For margin estimates only. No inventory valuation or historical accounting change.")}</p>
 {validCost&&<div className="rounded-lg border p-2">{prices.map(p=>p.value!=null&&<div key={p.name} className="flex justify-between text-sm"><span>{p.name}</span><span>{t("กำไรประมาณ","Est. margin")} {(p.value-Number(cost)).toFixed(2)} ฿</span></div>)}</div>}</>}
 {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}</div><footer className="flex justify-end gap-2 border-t p-3"><button type="button" onClick={close} disabled={busy} className="rounded-lg border px-3 py-2">{t("ปิด","Close")}</button><button type="submit" disabled={!enabled||!selected?.updated_at||!validCost||busy} className="rounded-lg bg-blue-700 px-3 py-2 font-bold text-white disabled:opacity-50">{busy?t("กำลังบันทึก","Saving"):uncertain?t("ส่งคำขอเดิมซ้ำ","Retry"):t("บันทึกต้นทุน","Save cost")}</button></footer></form></dialog>,document.body)}</div>;
}
