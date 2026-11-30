"use client";
import {useRef,useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {MAX_RW_BULK_ROWS,parseRwBulkCatalog,RwBulkCatalogError,type RwBulkRow} from "@/lib/retail-wholesale/bulk-catalog-command";
import {mergeCategoryNames,normalizeCategoryKey,normalizeCategoryName} from "@/lib/pos/category-normalization";
type Draft=RwBulkRow&{key:number};
type Saved={id:string;sku:string;updated_at:string};
const blank=(key:number):Draft=>({key,skuMode:"auto",sku:"",name:"",category:"",storePrice:"",onlinePrice:"",specialPrice:"",wholesalePrice:"",recommended:false});
const input="min-h-10 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 disabled:bg-slate-100";
type BranchOption={id:string;name:string;code:string|null};
export function RwBulkCatalogEntry({th,branchId,branchName,branchOptions,canSelectBranch,sessionBranchId,categories,enabled,canManage}:{th:boolean;branchId:string;branchName:string;branchOptions:BranchOption[];canSelectBranch:boolean;sessionBranchId:string;categories:{name:string;productCount:number}[];enabled:boolean;canManage:boolean}){
 const t=(a:string,b:string)=>th?a:b;
 const router=useRouter(),next=useRef(2),running=useRef(false);
 const [branchPending,startBranchTransition]=useTransition();
 const [nextBranchId,setNextBranchId]=useState(branchId);
 const [rows,setRows]=useState<Draft[]>([blank(1)]),[busy,setBusy]=useState(false),[error,setError]=useState(""),[errorRow,setErrorRow]=useState(0),[saved,setSaved]=useState<Saved[]|null>(null),[uncertain,setUncertain]=useState(false);
 const [newCategory,setNewCategory]=useState(""),[localCategories,setLocalCategories]=useState<string[]>([]),[defaultMode,setDefaultMode]=useState<RwBulkRow["skuMode"]>("auto");
 const options=mergeCategoryNames([...categories.map(c=>c.name),...localCategories],th?"th":"en");
 const locked=busy||branchPending||!!saved||uncertain||!canManage;
 const changed=rows.some(r=>r.name||r.category||r.sku||r.storePrice||r.onlinePrice||r.specialPrice||r.wholesalePrice||r.recommended||r.skuMode!=="auto")||localCategories.length>0||!!newCategory.trim();
 function switchBranch(){
  if(!canSelectBranch||busy||running.current||branchPending||uncertain||nextBranchId===branchId||!branchOptions.some(b=>b.id===nextBranchId))return;
  if(changed&&!saved&&!window.confirm(t("เปลี่ยนสาขาและล้างรายการที่ยังไม่ได้บันทึกหรือไม่?","Change branch and discard unsaved rows?")))return;
  const query=new URLSearchParams({branch_id:nextBranchId,view:"bulk-add"});
  startBranchTransition(()=>router.replace("/preview/pos/stock?"+query.toString()));
 }
 const update=(key:number,patch:Partial<RwBulkRow>)=>{if(locked)return;setRows(old=>old.map(r=>r.key===key?{...r,...patch}:r));setError("");setErrorRow(0);};
 function add(count:number){if(locked)return;setRows(old=>[...old,...Array.from({length:Math.min(count,MAX_RW_BULK_ROWS-old.length)},()=>({...blank(next.current++),skuMode:defaultMode}))]);}
 function remove(key:number){if(locked)return;setRows(old=>old.length===1?[blank(next.current++)]:old.filter(r=>r.key!==key));setError("");setErrorRow(0);}
 function addCategory(){const name=normalizeCategoryName(newCategory);if(!name||name.length>80||locked)return;const existing=options.find(n=>normalizeCategoryKey(n)===normalizeCategoryKey(name));if(!existing)setLocalCategories(old=>mergeCategoryNames([...old,name],th?"th":"en"));setNewCategory("");}
 function back(){if(busy||branchPending)return;if(changed&&!saved&&!window.confirm(t("กลับหน้าจัดการสินค้าโดยไม่เก็บรายการที่กรอกไว้หรือไม่?","Leave without keeping this draft?")))return;router.push("/preview/pos/stock?branch_id="+encodeURIComponent(branchId));}
 async function save(){
  if(running.current||locked||!enabled||branchId!==sessionBranchId||nextBranchId!==branchId)return;
  setError("");setErrorRow(0);
  const payload={branchId,rows:rows.map(({key:_key,...r})=>r)};
  let index=0;
  // Dry-run validation uses unique placeholder identifiers only; server issues real SKUs.
  try{parseRwBulkCatalog(payload,()=>("VALIDATION-"+String(++index)));}catch(e){const x=e instanceof RwBulkCatalogError?e:null;setErrorRow(x?.row??0);setError(message(x?.code??"RW_INVALID_CATALOG"));return;}
  running.current=true;setBusy(true);
  try{
   const res=await fetch("/api/backoffice/rw-catalog/bulk",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
   const body=await res.json().catch(()=>null);
   if(!res.ok||body?.error){
    if(!body?.error?.code||res.status>=500&&body.error.code==="RW_CATALOG_UNAVAILABLE"){setUncertain(true);setError(t("ไม่สามารถยืนยันผลบันทึกได้ กรุณากลับไปตรวจสอบรายการสินค้าก่อนส่งใหม่","Save outcome is uncertain. Check the catalogue before retrying."));return;}
    setErrorRow(Number.isSafeInteger(body.error.row)?body.error.row:0);setError(message(body.error.code));return;
   }
   if(!Array.isArray(body?.data)||body.data.length!==rows.length||body.data.some((r:Saved)=>typeof r?.id!=="string"||typeof r?.sku!=="string")){setUncertain(true);setError(t("ไม่สามารถยืนยันผลบันทึกได้ กรุณาตรวจสอบรายการสินค้าก่อนส่งใหม่","Save outcome is uncertain. Check the catalogue before retrying."));return;}
   setSaved(body.data);router.refresh();
  }catch{setUncertain(true);setError(t("การเชื่อมต่อขัดข้อง กรุณาตรวจสอบรายการสินค้าเดิมก่อนส่งใหม่","Connection failed. Check the catalogue before retrying."));}finally{running.current=false;setBusy(false);}
 }
 function message(code:string){const messages:Record<string,string>={RW_INVALID_CATALOG:t("กรุณาตรวจสอบชื่อ หมวดหมู่ SKU และราคา (ไม่เกิน 2 ตำแหน่ง)","Check name, category, SKU and prices (max 2 decimals)."),RW_DUPLICATE_SKU:t("SKU ซ้ำ กรุณาเปลี่ยนรหัส","Duplicate SKU."),RW_DUPLICATE_NAME:t("ชื่อสินค้าซ้ำ กรุณาตรวจสอบ","Duplicate product name."),RW_CATALOG_NOT_ENABLED:t("ยังไม่ได้เปิดสิทธิ์บันทึกสินค้าหลายรายการ","Bulk catalogue saving is not enabled."),RW_FORBIDDEN:t("ไม่มีสิทธิ์บันทึกสินค้า","Product saving is not permitted."),RW_BRANCH_SESSION_REQUIRED:t("กรุณาเข้าสู่สาขาที่ต้องการบันทึกสินค้า","Switch to the target branch session.")};return messages[code]??t("ไม่สามารถบันทึกสินค้าได้","Unable to save products.");}
 const prices=[["storePrice",t("ราคาขายหน้าร้าน","Store price")],["onlinePrice",t("ราคาขายออนไลน์","Online price")],["specialPrice",t("ราคาพิเศษ","Special price")],["wholesalePrice",t("ราคาขายส่ง","Wholesale price")]] as const;
 return <section className="rw-stock-layout flex h-full min-h-0 w-full flex-col overflow-y-auto bg-white text-slate-900">
 <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-4">
 <div><button type="button" disabled={busy||branchPending} onClick={back} className="mb-2 min-h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-800">{t("‹ กลับหน้าจัดการสินค้า","‹ Back to inventory")}</button><h2 className="text-xl font-extrabold">{t("เพิ่มสินค้าหลายรายการ · ค้าปลีก–ค้าส่ง","Bulk add products · Retail & wholesale")}</h2><p className="text-sm text-slate-600">{t("สาขา","Branch")}: {branchName}</p></div>
 <div className="flex flex-wrap items-end gap-2"><label className="grid gap-1 text-xs font-bold text-slate-700">{t("เลือกสาขา","Select branch")}<select aria-label={t("เลือกสาขา","Select branch")} value={nextBranchId} onChange={e=>setNextBranchId(e.target.value)} disabled={!canSelectBranch||busy||branchPending||uncertain} className={input+" min-w-[160px]"}>{branchOptions.map(b=><option key={b.id} value={b.id}>{b.name}{b.code?` (${b.code})`:""}</option>)}</select></label><button type="button" disabled={!canSelectBranch||busy||branchPending||uncertain||nextBranchId===branchId} onClick={switchBranch} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800 disabled:opacity-50">{branchPending?t("กำลังเปลี่ยน...","Switching..."):t("เลือกสาขา","Select")}</button><span className="self-center text-sm font-semibold tabular-nums">{rows.length} / {MAX_RW_BULK_ROWS} {t("รายการ","rows")}</span><button type="button" disabled={locked||!enabled||branchId!==sessionBranchId||nextBranchId!==branchId} title={branchId!==sessionBranchId?t("กรุณาเข้าสู่ระบบ POS ของสาขาที่เลือกก่อนบันทึก","Sign in to POS for the selected branch before saving."):!enabled?t("ยังไม่มีสิทธิ์บันทึกสินค้า","Product saving is not enabled."):undefined} onClick={()=>void save()} className="min-h-11 rounded-xl bg-blue-700 px-4 text-sm font-bold text-white disabled:opacity-50" style={{color:"#fff",backgroundColor:"#1d4ed8"}}>{busy?t("กำลังบันทึก...","Saving..."):t("บันทึกทั้งหมด","Save all")}</button></div>
 </header>
 <main className="space-y-3 p-3 sm:p-4">
 <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
 <label className="grid gap-1 text-xs font-bold">{t("ค่าเริ่มต้น SKU สำหรับแถวใหม่","Default SKU mode for new rows")}<select disabled={locked} value={defaultMode} onChange={e=>setDefaultMode(e.target.value as RwBulkRow["skuMode"])} className={input}><option value="auto">{t("รันอัตโนมัติ","Auto")}</option><option value="manual">{t("ใส่เอง","Manual")}</option><option value="both">{t("ทั้ง 2 แบบ","Both")}</option></select></label>
 <button type="button" disabled={locked} onClick={()=>{setRows(old=>old.map(r=>({...r,skuMode:defaultMode})));setError("");setErrorRow(0);}} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold">{t("ใช้โหมดกับทุกแถว","Apply mode to all")}</button>
 <label className="grid min-w-[170px] flex-1 gap-1 text-xs font-bold">{t("เพิ่มตัวเลือกหมวดหมู่","Add category option")}<input disabled={locked} maxLength={80} value={newCategory} onChange={e=>setNewCategory(e.target.value)} className={input} placeholder={t("ชื่อหมวดหมู่ใหม่","New category")}/></label>
 <button type="button" disabled={locked||!normalizeCategoryName(newCategory)} onClick={addCategory} className="min-h-10 rounded-lg border border-blue-300 bg-white px-3 text-xs font-bold text-blue-800">+ {t("เพิ่มหมวดหมู่","Add category")}</button>
 </div>
 <p className="text-xs text-slate-600">{t("รองรับ Code128 และเลขศูนย์นำหน้า · ทั้ง 2 แบบ: ใส่รหัสเอง หรือเว้นว่างเพื่อรันอัตโนมัติ · หมวดหมู่ใหม่จะบันทึกพร้อมสินค้า","Code128 and leading zeros preserved · Both: enter SKU or leave blank for auto · New categories saved with products.")}</p>
 {error&&<div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{errorRow>0?(th?"แถวที่ ":"Row ")+errorRow+": ":""}{error}{!uncertain&&<span> {t("ยังไม่มีรายการใดในชุดนี้ถูกบันทึก","No row in this batch was saved.")}</span>}</div>}
 {saved&&<div role="status" className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 font-semibold text-emerald-900">{t("บันทึกสินค้าสำเร็จ","Products saved")}: {saved.length} {t("รายการ","items")}</div>}
 <div className="max-h-[60dvh] overflow-auto rounded-xl border border-slate-200"><table className="w-full min-w-[1500px] border-collapse text-left text-sm"><thead className="sticky top-0 z-10 bg-slate-100"><tr>{[t("ลำดับ","No."),"SKU / "+t("บาร์โค้ด","Barcode"),t("หมวดหมู่","Category"),t("ชื่อสินค้า","Product name"),t("สต๊อก (ชิ้น)","Stock"),t("ต้นทุน","Cost"),...prices.map(x=>x[1]),t("แนะนำ","Recommended"),t("จัดการ","Actions")].map(h=><th key={h} className="border-b border-slate-200 px-2 py-3 text-xs font-bold text-slate-700">{h}</th>)}</tr></thead><tbody>
 {rows.map((r,i)=><tr key={r.key} className={errorRow===i+1?"bg-red-50":"even:bg-slate-50"}><td className="border-b p-2 font-bold">{i+1}</td><td className="min-w-[240px] border-b p-2"><fieldset disabled={locked} className="grid gap-2"><legend className="sr-only">{t("โหมดบาร์โค้ดแถว","Barcode mode row")} {i+1}</legend><div className="flex flex-wrap gap-2 text-xs">{(["auto","manual","both"] as const).map((m,j)=><label key={m} className="flex items-center gap-1"><input type="radio" name={"sku-"+r.key} checked={r.skuMode===m} onChange={()=>update(r.key,{skuMode:m})}/>{[t("รันอัตโนมัติ","Auto"),t("ใส่เอง","Manual"),t("ทั้ง 2 แบบ","Both")][j]}</label>)}</div>{saved?<span className="font-mono font-bold">{saved[i]?.sku}</span>:r.skuMode!=="auto"?<input aria-label={"SKU "+(i+1)} value={r.sku} maxLength={40} onChange={e=>update(r.key,{sku:e.target.value})} className={input} placeholder={r.skuMode==="both"?t("เว้นว่างเพื่อรัน","Blank for auto"):t("ระบุรหัส","Enter SKU")}/>:<span className="text-xs text-slate-500">{t("ระบบจะสร้างรหัสเมื่อบันทึก","Generated on save")}</span>}</fieldset></td>
 <td className="min-w-[160px] border-b p-2"><select aria-label={t("หมวดหมู่แถว ","Category row ")+(i+1)} disabled={locked} value={r.category} onChange={e=>update(r.key,{category:e.target.value})} className={input}><option value="">{t("เลือกหมวดหมู่","Select category")}</option>{options.map(n=><option key={n} value={n}>{n}</option>)}</select></td>
 <td className="min-w-[220px] border-b p-2"><input aria-label={t("ชื่อสินค้าแถว ","Product name row ")+(i+1)} disabled={locked} maxLength={120} value={r.name} onChange={e=>update(r.key,{name:e.target.value})} className={input}/></td>
 <td className="border-b p-2 text-center tabular-nums">0</td><td className="border-b p-2 text-center">—</td>
 {prices.map(([k,label])=><td key={k} className="min-w-[112px] border-b p-2"><input aria-label={label+" "+(i+1)} disabled={locked} inputMode="decimal" value={r[k]} onChange={e=>update(r.key,{[k]:e.target.value})} className={input+" text-right tabular-nums"} placeholder={k==="storePrice"?"0.00":"—"}/></td>)}
 <td className="border-b p-2 text-center"><input type="checkbox" aria-label={t("สินค้าแนะนำแถว ","Recommended row ")+(i+1)} disabled={locked} checked={r.recommended} onChange={e=>update(r.key,{recommended:e.target.checked})}/></td><td className="border-b p-2">{saved?<span className="font-bold text-emerald-700">{t("สำเร็จ","Saved")}</span>:<button type="button" disabled={locked} onClick={()=>remove(r.key)} className="rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-bold text-red-700">{t("ลบแถว","Remove")}</button>}</td></tr>)}
 </tbody></table></div>
 <div className="flex flex-wrap items-center gap-2"><button type="button" disabled={locked||rows.length>=MAX_RW_BULK_ROWS} onClick={()=>add(1)} className="min-h-11 rounded-xl border border-blue-300 bg-blue-50 px-4 font-bold text-blue-900">+ {t("เพิ่มรายการ","Add row")}</button><button type="button" disabled={locked||rows.length>=MAX_RW_BULK_ROWS} onClick={()=>add(5)} className="min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-bold">+ 5 {t("รายการ","rows")}</button><span className="text-xs text-slate-600">{t("จำนวนเริ่มต้น 0 ชิ้น · รับสินค้าและต้นทุนผ่านระบบสต๊อกเดิม · ราคาออนไลน์/ขายส่งยังไม่เชื่อมการชำระเงิน","Zero opening stock · Receipts and cost through inventory workflow · Online/wholesale prices not yet connected to checkout.")}</span></div>
 </main></section>;
}
