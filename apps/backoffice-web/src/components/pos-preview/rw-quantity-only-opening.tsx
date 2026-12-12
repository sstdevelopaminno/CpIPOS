"use client";
import {useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {fetchCatalogJson} from "@/lib/retail-wholesale/catalog-batch-client";
import {parseRwQuantityOnlyCommand} from "@/lib/retail-wholesale/quantity-only-opening";
type Choice={id:string;name:string;sku:string|null};
type Snapshot={productId:string;sku:string|null;name:string;sellUnit:string;expectedUpdatedAt:string;recoveredQuantity:number|null;openingQuantity:number|null;valuationStatus:"not_opened"|"pending_cost"|"valued";unitCost:number|null;costResolutionEnabled?:boolean};
type Command=Record<string,unknown>;
const endpoint="/api/backoffice/rw-live-branch-stock/quantity-only";
export function RwQuantityOnlyOpening({th,branchId,products}:{th:boolean;branchId:string;products:Choice[]}){
 const t=(a:string,b:string)=>th?a:b;
 const router=useRouter(),running=useRef(false),pending=useRef<Command|null>(null);
 const [query,setQuery]=useState(""),[selected,setSelected]=useState(""),[snapshot,setSnapshot]=useState<Snapshot|null>(null);
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[message,setMessage]=useState(""),[evidence,setEvidence]=useState(""),[cost,setCost]=useState("");
 const choices=products.filter(p=>!query||p.name.toLowerCase().includes(query.toLowerCase())||p.sku?.toLowerCase().includes(query.toLowerCase())).slice(0,40);
 async function load(id:string){
  if(running.current||uncertain)return;
  running.current=true;setBusy(true);setSnapshot(null);setMessage("");setSelected(id);setEvidence("");setCost("");
  try{
   const {res,body}=await fetchCatalogJson(endpoint+"?productId="+encodeURIComponent(id),{cache:"no-store"});
   const d=body?.data;
   if(!res.ok||body?.error||d?.productId!==id||typeof d.sellUnit!=="string"||typeof d.expectedUpdatedAt!=="string"||!["not_opened","pending_cost","valued"].includes(d.valuationStatus))throw Error();
   setSnapshot(d as Snapshot);
  }catch{setMessage(t("โหลดข้อมูลไม่ได้ กรุณาตรวจสอบสิทธิ์และลองใหม่","Cannot load recovery status. Check access and retry."));}
  finally{running.current=false;setBusy(false);}
 }
 async function submit(){
  if(running.current||!snapshot)return;
  let command=pending.current;
  if(!uncertain){
   const operation=snapshot.valuationStatus==="not_opened"?"open":snapshot.valuationStatus==="pending_cost"&&snapshot.costResolutionEnabled===true?"resolve":null;
   if(!operation)return;
   command={operation,branchId,productId:snapshot.productId,requestId:crypto.randomUUID(),
    expectedUpdatedAt:snapshot.expectedUpdatedAt,sellUnit:snapshot.sellUnit,evidence:evidence.trim(),
    ...(operation==="open"?{quantity:snapshot.recoveredQuantity}:{unitCost:cost})};
   try{parseRwQuantityOnlyCommand(command);}catch{setMessage(t("กรุณาตรวจสอบหลักฐาน จำนวน หรือราคาต้นทุน","Verify source reference, quantity or cost."));return;}
   pending.current=command;
  }
  if(!command)return;
  running.current=true;setBusy(true);setMessage("");
  try{
   const {res,body}=await fetchCatalogJson(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(command)});
   const d=body?.data;
   if(res.ok&&!body?.error&&d?.product_id===snapshot.productId&&typeof d.movement_id==="string"&&["pending_cost","valued"].includes(d.valuation_status)){
    pending.current=null;setUncertain(false);setSnapshot(null);setEvidence("");setCost("");
    setMessage(t("บันทึกแล้ว กรุณาโหลดสถานะสินค้าล่าสุดก่อนดำเนินการต่อ","Recorded. Reload current product status before continuing."));router.refresh();
   }else{
    // Even a changed gate or session can follow an earlier uncertain commit.
    // Keep the exact command for retry. Server-side opening ledger rejects double posting.
    setUncertain(true);setMessage(t("ยังยืนยันผลไม่ได้ ให้ส่งคำขอเดิมซ้ำหรือตรวจสอบประวัติ ห้ามสร้างยอดใหม่","Outcome not confirmed. Retry the identical request or reconcile history; do not create another opening."));
   }
  }catch{setUncertain(true);setMessage(t("การเชื่อมต่อขัดข้อง กรุณาส่งคำขอเดิมซ้ำ","Connection lost. Retry the same request."));}
  finally{running.current=false;setBusy(false);}
 }
 const locked=busy||uncertain;
 return <details className="w-full rounded-lg border border-amber-200 bg-white p-3 text-sm">
  <summary className="cursor-pointer font-bold">{t("ยอดยกมาจากใบตรวจนับ / รอกำหนดต้นทุน","Recovered opening / pending cost")}</summary>
  <div className="mt-3 grid gap-2">
   <p>{t("ใช้ยอดนับที่ตรวจสอบแล้วเท่านั้น สินค้าที่รอต้นทุนยังไม่พร้อมขาย","Only verified recovered counts are accepted. Pending-cost stock is not sellable.")}</p>
   <p className="text-amber-800">{t("การกำหนดต้นทุนเป็นการปรับมูลค่าสินค้าคงคลังเท่านั้น ไม่ใช่การลงบัญชี GL หรือการปิดบัญชียอดยกมา","Cost resolution values inventory only. It does not post a GL journal or close opening accounts.")}</p>
   <label>{t("ค้นหาชื่อสินค้า / SKU","Search product / SKU")}<input className="mt-1 w-full rounded border p-2" value={query} disabled={locked} onChange={e=>setQuery(e.target.value)}/></label>
   <label>{t("เลือกสินค้า","Choose product")}<select className="mt-1 w-full rounded border p-2" disabled={locked} value={selected} onChange={e=>{if(e.target.value)void load(e.target.value);else{setSelected("");setSnapshot(null);}}}>
    <option value="">{t("เลือกสินค้า","Choose product")}</option>
    {choices.map(p=><option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}
   </select></label>
   <button type="button" disabled={locked||!selected} className="rounded border p-2" onClick={()=>void load(selected)}>{t("โหลดสถานะล่าสุด","Reload status")}</button>
   {snapshot&&<div className="grid gap-2 rounded border p-2">
    <strong>{snapshot.name} · {snapshot.sku}</strong>
    <p>{t("ยอดตรวจนับอ้างอิง","Recovered count")}: {snapshot.recoveredQuantity??"—"} {snapshot.sellUnit}</p>
    <p>{t("ยอดยกมาที่บันทึก","Posted opening")}: {snapshot.openingQuantity??"—"} {snapshot.sellUnit}</p>
    <p>{snapshot.valuationStatus==="pending_cost"?t("รอกำหนดต้นทุน (ยังไม่พร้อมขาย)","Pending cost (not sellable)"):snapshot.valuationStatus==="valued"?t("กำหนดต้นทุนแล้ว","Cost recorded"):t("ยังไม่ได้ลงยอดยกมา","Opening not posted")}</p>
    {snapshot.valuationStatus==="valued"?<p>{t("ต้นทุนยกมา","Opening unit cost")}: {snapshot.unitCost??"—"} THB</p>:snapshot.valuationStatus==="pending_cost"&&snapshot.costResolutionEnabled!==true?<p className="text-amber-800">{t("ลงจำนวนแล้ว รอเปิดสิทธิ์กำหนดต้นทุน สินค้ายังไม่พร้อมขาย","Quantity recorded. Cost resolution is disabled; stock is not sellable.")}</p>:<>
     <label>{t("อ้างอิงเอกสารจริง","Actual source document reference")}<input value={evidence} disabled={locked} maxLength={120} onChange={e=>setEvidence(e.target.value)} className="mt-1 w-full rounded border p-2"/></label>
     {snapshot.valuationStatus==="pending_cost"&&<label>{t("ต้นทุนจริงต่อหน่วยขาย (บาท)","Verified cost per sell unit (THB)")}<input value={cost} disabled={locked} inputMode="decimal" onChange={e=>setCost(e.target.value)} className="mt-1 w-full rounded border p-2"/></label>}
     <button type="button" className="rounded bg-blue-700 p-2 font-bold text-white disabled:opacity-50" disabled={busy||(!uncertain&&(!evidence.trim()||(snapshot.valuationStatus==="not_opened"&&snapshot.recoveredQuantity===null)))} onClick={()=>void submit()}>
      {uncertain?t("ส่งคำขอเดิมซ้ำ","Retry identical request"):snapshot.valuationStatus==="pending_cost"?t("ยืนยันต้นทุนจริง","Confirm verified cost"):t("ยืนยันยอดยกมา","Confirm opening")}
     </button>
    </>}
   </div>}
   {message&&<p role="status" className="rounded bg-slate-50 p-2">{message}</p>}
  </div>
 </details>;
}
