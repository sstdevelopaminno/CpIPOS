"use client";
import {useEffect,useRef,useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {MAX_RW_BULK_ROWS,parseRwBulkCatalog,RwBulkCatalogError,type RwBulkRow} from "@/lib/retail-wholesale/bulk-catalog-command";
import {mergeCategoryNames,normalizeCategoryKey,normalizeCategoryName} from "@/lib/pos/category-normalization";
import {catalogTemplateCsv,parseCatalogCsvDocument,catalogPrintHtml,RW_CSV_MAX_BYTES,RW_BATCH_PATTERN} from "@/lib/retail-wholesale/catalog-csv";
import {issueCatalogBatch,lookupCatalogBatch,lookupCatalogMaster,fetchCatalogJson,isDefinitiveMasterAppendRejection} from "@/lib/retail-wholesale/catalog-batch-client";
type Draft=RwBulkRow&{key:number};
type Saved={id:string;sku:string;updated_at:string};
const blank=(key:number):Draft=>({key,skuMode:"auto",sku:"",name:"",category:"",storePrice:"",onlinePrice:"",specialPrice:"",wholesalePrice:"",recommended:false});
const input="min-h-10 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 disabled:bg-slate-100";
type BranchOption={id:string;name:string;code:string|null};
export function RwBulkCatalogEntry({th,branchId,branchName,branchOptions,canSelectBranch,sessionBranchId,delegatedCatalogAccess=false,categories,unitOptions=null,openingEnabled=false,enabled,canManage,batchEnabled=false,masterEnabled=false,recoveryScope=null}:{th:boolean;branchId:string;branchName:string;branchOptions:BranchOption[];canSelectBranch:boolean;sessionBranchId:string;delegatedCatalogAccess?:boolean;categories:{name:string;productCount:number}[];unitOptions?:string[]|null;openingEnabled?:boolean;enabled:boolean;canManage:boolean;batchEnabled?:boolean;masterEnabled?:boolean;recoveryScope?:string|null}){
 const t=(a:string,b:string)=>th?a:b;
 const router=useRouter(),next=useRef(2),running=useRef(false);
 const [branchPending,startBranchTransition]=useTransition();
 const [nextBranchId,setNextBranchId]=useState(branchId);
 const [batchNo,setBatchNo]=useState("");
 const [recoveryBatch,setRecoveryBatch]=useState<string|null>(null);
 const templateRequest=useRef<string|null>(null);
 const appendRequest=useRef<string|null>(null);
 const [totalRows,setTotalRows]=useState<number|null>(null),[savedRange,setSavedRange]=useState<{first:number;last:number}|null>(null);
 const [recoveryReady,setRecoveryReady]=useState(!masterEnabled);
 const [openingMaster,setOpeningMaster]=useState(false);
 const [openedMaster,setOpenedMaster]=useState<string|null>(null);
 const [masterError,setMasterError]=useState("");
 const recoveryPrefix=recoveryScope?"cpi:rw-master:v1:"+recoveryScope+":"+branchId+":":null;
 const [rows,setRows]=useState<Draft[]>([blank(1)]),[busy,setBusy]=useState(false),[error,setError]=useState(""),[errorRow,setErrorRow]=useState(0),[saved,setSaved]=useState<Saved[]|null>(null),[uncertain,setUncertain]=useState(false);
 const [newCategory,setNewCategory]=useState(""),[localCategories,setLocalCategories]=useState<string[]>([]),[defaultMode,setDefaultMode]=useState<RwBulkRow["skuMode"]>("auto");
 useEffect(()=>{
  if(!masterEnabled){setRecoveryReady(true);return;}
  if(!recoveryPrefix){setError("RW_BATCH_UNAVAILABLE");return;}
  try{
   const keys=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).filter((k):k is string=>!!k&&k.startsWith(recoveryPrefix)).sort();
   if(keys.length){
    const stored=JSON.parse(localStorage.getItem(keys[0])??"null");
    if(!stored||stored.branchId!==branchId||!RW_BATCH_PATTERN.test(stored.batchNo)||typeof stored.requestId!=="string"||keys[0]!==recoveryPrefix+stored.requestId||stored.action!=="append")throw Error("RW_BATCH_INVALID");
    let i=0;parseRwBulkCatalog({branchId,rows:stored.rows},()=>("VALIDATION-"+String(++i)),openingEnabled&&batchEnabled);
    const restored=stored.rows as RwBulkRow[];
    appendRequest.current=stored.requestId;setBatchNo(stored.batchNo);setRecoveryBatch(stored.batchNo);
    setRows(restored.map(r=>({...r,key:next.current++})));setLocalCategories(mergeCategoryNames(restored.map(r=>r.category),"th"));
   }
   setRecoveryReady(true);
  }catch{setError("RW_BATCH_UNAVAILABLE");}
 },[masterEnabled,recoveryPrefix,branchId,openingEnabled,batchEnabled]);
 const options=mergeCategoryNames([...categories.map(c=>c.name),...localCategories],th?"th":"en");
 const saveLocked=!recoveryReady||busy||branchPending||!!saved||uncertain||!canManage||!enabled||(branchId!==sessionBranchId&&!delegatedCatalogAccess)||!!recoveryBatch&&!batchEnabled;
 const locked=saveLocked||!!recoveryBatch;
 const blockedReason=(branchId!==sessionBranchId&&!delegatedCatalogAccess)?t("กรุณาเข้าสู่ POS ของสาขานี้ก่อนบันทึก","Sign in to POS for this branch before saving."):!canManage?t("ไม่มีสิทธิ์บันทึกสินค้า","Product saving is not permitted."):!enabled?t("ยังไม่สามารถบันทึกได้ในขณะนี้","Saving is currently unavailable."):nextBranchId!==branchId?t("กรุณากดยืนยันเลือกสาขา หรือเลือกกลับสาขาปัจจุบัน","Confirm the branch selection or return to the current branch."):"";
 const changed=!!batchNo||rows.some(r=>r.name||r.category||r.sku||r.storePrice||r.onlinePrice||r.specialPrice||r.wholesalePrice||r.recommended||r.skuMode!=="auto")||localCategories.length>0||!!newCategory.trim();
 function switchBranch(){
  if(!canSelectBranch||busy||running.current||branchPending||uncertain||!!recoveryBatch||nextBranchId===branchId||!branchOptions.some(b=>b.id===nextBranchId))return;
  if(recoveryBatch||uncertain)return;if(changed&&!saved&&!window.confirm(t("เปลี่ยนสาขาและล้างรายการที่ยังไม่ได้บันทึกหรือไม่?","Change branch and discard unsaved rows?")))return;
  const query=new URLSearchParams({branch_id:nextBranchId,view:"bulk-add"});
  startBranchTransition(()=>router.replace("/preview/pos/stock?"+query.toString()));
 }
 const update=(key:number,patch:Partial<RwBulkRow>)=>{if(locked)return;setRows(old=>old.map(r=>r.key===key?{...r,...patch}:r));setError("");setErrorRow(0);};
 function add(count:number){if(locked)return;setRows(old=>[...old,...Array.from({length:Math.min(count,MAX_RW_BULK_ROWS-old.length)},()=>({...blank(next.current++),skuMode:defaultMode}))]);}
 function remove(key:number){if(locked)return;setRows(old=>old.length===1?[blank(next.current++)]:old.filter(r=>r.key!==key));setError("");setErrorRow(0);}
 function addCategory(){const name=normalizeCategoryName(newCategory);if(!name||name.length>80||locked)return;const existing=options.find(n=>normalizeCategoryKey(n)===normalizeCategoryKey(name));if(!existing)setLocalCategories(old=>mergeCategoryNames([...old,name],th?"th":"en"));setNewCategory("");}
 function back(){if(busy||branchPending||recoveryBatch||uncertain)return;if(changed&&!saved&&!window.confirm(t("กลับหน้าจัดการสินค้าโดยไม่เก็บรายการที่กรอกไว้หรือไม่?","Leave without keeping this draft?")))return;router.push("/preview/pos/stock?branch_id="+encodeURIComponent(branchId));}
 async function ensureBatch(){
  if(!batchEnabled)return undefined;
  const existing=batchNo.trim().toUpperCase();
  if(existing){if(!RW_BATCH_PATTERN.test(existing))throw Error("RW_BATCH_INVALID");return existing;}
  templateRequest.current??=crypto.randomUUID();
  const batch=await issueCatalogBatch(branchId,"template",[],templateRequest.current);
  setBatchNo(batch.batchNo);setOpenedMaster(null);setMasterError("");return batch.batchNo;
 }
 async function downloadTemplate(print=false){
  if(running.current||batchEnabled&&(locked||nextBranchId!==branchId))return;
  const win=print?window.open("","_blank","width=1120,height=800"):null;
  if(print&&!win){setError(t("โปรดอนุญาตหน้าต่างพิมพ์","Allow print pop-ups"));return;}
  if(win)win.opener=null;
  running.current=true;setBusy(true);setError("");
  try{
   const n=await ensureBatch();
   if(n){if(masterEnabled){const found=await lookupCatalogMaster(branchId,n);setTotalRows(found.totalRows);}else{const found=await lookupCatalogBatch(branchId,n);if(found.kind!=="template"||found.importedAt)throw Error("RW_BATCH_CONFLICT");}}
   if(win){win.document.open();win.document.write(catalogPrintHtml([],branchName,th,new Date().toLocaleString(th?"th-TH":"en-GB",{timeZone:"Asia/Bangkok"}),n,true));win.document.close();win.document.getElementById("rw-print")?.addEventListener("click",()=>win.print());win.focus();}
   else{
    const url=URL.createObjectURL(new Blob([catalogTemplateCsv(n,th)],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download=(n??"rw-product-template")+".csv";document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
   }
  }catch(e){win?.close();setError(message(e instanceof Error?e.message:"RW_BATCH_UNAVAILABLE"));}
  finally{running.current=false;setBusy(false);}
 }
 async function loadCsv(file:File){
  if(locked||running.current||nextBranchId!==branchId)return;
  if(changed&&!window.confirm(t("แทนที่รายการที่ยังไม่ได้บันทึกด้วยไฟล์ CSV หรือไม่?","Replace unsaved draft rows with CSV?")))return;
  setError("");setErrorRow(0);
  if(file.size>RW_CSV_MAX_BYTES){setError(message("RW_CSV_TOO_LARGE"));return;}
  running.current=true;setBusy(true);
  try{
   const doc=parseCatalogCsvDocument(await file.text(),openingEnabled&&batchEnabled);
   const parsed=doc.rows;
   if(parsed.some(r=>r.sellUnit&&(!unitOptions||!unitOptions.includes(r.sellUnit))))throw Error("RW_UNIT_UNKNOWN");
   const selected=doc.batchNo??(batchEnabled?batchNo.trim().toUpperCase():"");
   let index=0;parseRwBulkCatalog({branchId,rows:parsed},()=>("VALIDATION-"+String(++index)),openingEnabled&&batchEnabled);
   let selectedTotalRows:number|null=null;
   if(selected){if(!batchEnabled)throw Error("RW_BATCH_UNAVAILABLE");if(!RW_BATCH_PATTERN.test(selected))throw Error("RW_BATCH_INVALID");if(masterEnabled){const found=await lookupCatalogMaster(branchId,selected);selectedTotalRows=found.totalRows;}else{const found=await lookupCatalogBatch(branchId,selected);if(found.kind!=="template"||found.importedAt)throw Error("RW_BATCH_CONFLICT");}}
   // Publish the batch identity and count together only after the entire CSV validates.
   setBatchNo(selected);setTotalRows(selectedTotalRows);setOpenedMaster(masterEnabled&&selected?selected:null);setMasterError("");templateRequest.current=null;
   setRows(parsed.map(r=>({...r,key:next.current++})));setLocalCategories(mergeCategoryNames(parsed.map(r=>r.category),th?"th":"en"));setNewCategory("");
  }catch(e){const x=e instanceof RwBulkCatalogError?e:null;setErrorRow(x?.row??0);setError(message(x?.code??(e instanceof Error?e.message:"RW_CSV_FORMAT")));}
  finally{running.current=false;setBusy(false);}
 }
 async function save(){
  if(running.current||saveLocked||!enabled||(branchId!==sessionBranchId&&!delegatedCatalogAccess)||nextBranchId!==branchId)return;
  setError("");setErrorRow(0);
  if(batchEnabled&&batchNo.trim()&&!RW_BATCH_PATTERN.test(batchNo.trim().toUpperCase())){setError(message("RW_BATCH_INVALID"));return;}
  const payload={branchId,rows:rows.map(({key:_key,...r})=>r)};
  let index=0;
  // Dry-run validation uses unique placeholder identifiers only; server issues real SKUs.
  try{parseRwBulkCatalog(payload,()=>("VALIDATION-"+String(++index)),openingEnabled&&batchEnabled);}catch(e){const x=e instanceof RwBulkCatalogError?e:null;setErrorRow(x?.row??0);setError(message(x?.code??"RW_INVALID_CATALOG"));return;}
  const openingRows=rows.filter(r=>r.openingQuantity);
  if(openingRows.length&&!recoveryBatch&&!window.confirm(t("ยืนยันสร้าง SKU ใหม่พร้อมบันทึกยอดยกมา "+openingRows.length+" รายการ ตามจำนวนและต้นทุนที่แสดง? ไม่เขียนทับสินค้าเดิม","Confirm opening balances and costs for "+openingRows.length+" new SKUs? Existing stock is never overwritten.")))return;
  running.current=true;setBusy(true);
  let sent=false,issuedBatch:string|undefined;
  const unconfirmed=()=>{if(issuedBatch)setRecoveryBatch(issuedBatch);else setUncertain(true);setError(issuedBatch?t("ยังยืนยันผลไม่ได้ ให้กดบันทึกซ้ำด้วยเลขชุดและรายการเดิมที่ล็อกไว้","Outcome unconfirmed. Retry the same locked batch and rows."):t("ไม่สามารถยืนยันผลบันทึกได้ กรุณาตรวจสอบรายการสินค้าก่อนส่งใหม่","Save outcome is uncertain. Check the catalogue before retrying."));};
  try{
   const n=recoveryBatch??await ensureBatch();issuedBatch=n;
   const append=!!n&&masterEnabled;
   if(append){
    if(!recoveryPrefix)throw Error("RW_BATCH_UNAVAILABLE");
    if(!recoveryBatch)await lookupCatalogMaster(branchId,n!);
    appendRequest.current??=crypto.randomUUID();
    const record=JSON.stringify({action:"append",batchNo:n,requestId:appendRequest.current,...payload});
    const storageKey=recoveryPrefix+appendRequest.current;
    const prior=localStorage.getItem(storageKey);
    if(prior!==null&&prior!==record)throw Error("RW_BATCH_CONFLICT");
    localStorage.setItem(storageKey,record);
   }
   sent=true;
   const {res,body}=await fetchCatalogJson(n?"/api/backoffice/rw-catalog/batches":"/api/backoffice/rw-catalog/bulk",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(n?append?{action:"append",batchNo:n,requestId:appendRequest.current,...payload}:{action:"import",batchNo:n,...payload}:payload)});
   if(!res.ok||body?.error){
    const definitive=append&&isDefinitiveMasterAppendRejection(res.status,body?.error?.code);
    if((recoveryBatch&&!definitive)||!body?.error?.code||res.status>=500){unconfirmed();return;}
    if(append&&recoveryPrefix&&appendRequest.current){localStorage.removeItem(recoveryPrefix+appendRequest.current);appendRequest.current=null;setRecoveryBatch(null);}
    setErrorRow(Number.isSafeInteger(body.error.row)?body.error.row:0);setError(message(body.error.code));return;
   }
   const results=n?body?.data?.products:body?.data;
   if(n&&body?.data?.batchNo!==n||!Array.isArray(results)||results.length!==rows.length||results.some((r:Saved)=>typeof r?.id!=="string"||typeof r?.sku!=="string")){unconfirmed();return;}
   if(append){const d=body.data;if(d.requestId!==appendRequest.current||!Number.isSafeInteger(d.firstNo)||!Number.isSafeInteger(d.lastNo)||d.firstNo<1||d.lastNo-d.firstNo+1!==results.length){unconfirmed();return;}
    setSavedRange({first:d.firstNo,last:d.lastNo});setTotalRows(d.lastNo);
    if(recoveryPrefix&&appendRequest.current)localStorage.removeItem(recoveryPrefix+appendRequest.current);appendRequest.current=null;
   }
   setRecoveryBatch(null);setSaved(results);router.refresh();
  }catch(e){if(!sent){setError(message(e instanceof Error?e.message:"RW_BATCH_UNAVAILABLE"));}else{unconfirmed();}}finally{running.current=false;setBusy(false);}
 }

 async function openMaster(){
  if(!masterEnabled||locked||running.current||nextBranchId!==branchId)return;
  const n=batchNo.trim().toUpperCase();
  setOpenedMaster(null);setMasterError("");setTotalRows(null);
  if(!RW_BATCH_PATTERN.test(n)){setMasterError(message("RW_BATCH_INVALID"));return;}
  running.current=true;setBusy(true);setOpeningMaster(true);
  try{
   const found=await lookupCatalogMaster(branchId,n);
   setBatchNo(found.batchNo);setTotalRows(found.totalRows);setOpenedMaster(found.batchNo);
  }catch(e){setMasterError(message(e instanceof Error?e.message:"RW_BATCH_UNAVAILABLE"));}
  finally{running.current=false;setBusy(false);setOpeningMaster(false);}
 }
 function message(code:string){const messages:Record<string,string>={RW_BATCH_TIMEOUT:t("การเชื่อมต่อเกินเวลา กรุณาลองใหม่ด้วยเลขชุดเดิม","Request timed out. Retry with the same batch."),RW_BATCH_INVALID:t("เลขชุดไม่ถูกต้อง","Invalid batch number"),RW_BATCH_CONFLICT:t("ชุดนี้เป็นรายงานหรือถูกบันทึกแล้ว กรุณาใช้แบบฟอร์มชุดใหม่","Batch is a report or already committed; use a new template"),RW_BATCH_UNAVAILABLE:t("ระบบทะเบียนเลขชุดยังไม่พร้อม","Batch registry is unavailable"),RW_BATCH_NOT_FOUND:t("ไม่พบเลขชุดของสาขานี้","Batch not found in this branch"),RW_CSV_TOO_LARGE:t("ไฟล์ใหญ่เกิน 256 KB","File exceeds 256 KB"),RW_CSV_HEADER:t("หัวตารางไม่ตรงกับไฟล์ต้นแบบ CSV","CSV headers do not match the template"),RW_CSV_EMPTY:t("ไม่พบรายการในไฟล์","No rows in file"),RW_CSV_ROW_LIMIT:t("นำเข้าได้สูงสุด 50 รายการต่อครั้ง","Maximum 50 rows per import"),RW_CSV_FORMAT:t("ข้อมูล CSV ไม่ถูกต้อง กรุณาตรวจสอบคอลัมน์และเครื่องหมายคำพูด","Invalid CSV columns or quoting"),RW_INVALID_OPENING_STOCK:t("ยอดยกมาต้องเป็นจำนวนเต็มบวกพร้อมหน่วยที่ลงทะเบียนและต้นทุนต่อหน่วยมากกว่า 0","Opening balance requires a positive integer, registered unit and positive unit cost."),RW_BRANCH_STOCK_NOT_ENABLED:t("สาขานี้ยังไม่เปิดนำเข้ายอดยกมา","Opening stock is unavailable in this branch."),RW_UNIT_UNKNOWN:t("ไม่พบหน่วยในทะเบียนของสาขา กรุณาเพิ่มหน่วยก่อน","Unit not registered in this branch. Add it first."),RW_UNIT_UNAVAILABLE:t("ระบบหน่วยสินค้ายังไม่พร้อม","Product units unavailable."),RW_CSV_STOCK_COST_READONLY:t("กรุณาล้างยอดสต๊อกและต้นทุนก่อนนำเข้า สินค้าใหม่เริ่มที่ 0 ชิ้น","Clear stock and cost values before importing; new products start at zero"),RW_CSV_STATUS_READONLY:t("นำเข้าได้เฉพาะสินค้าใหม่สถานะพร้อมขาย","Only new active products can be imported"),RW_INVALID_CATALOG:t("กรุณาตรวจสอบชื่อ หมวดหมู่ SKU และราคา (ไม่เกิน 2 ตำแหน่ง)","Check name, category, SKU and prices (max 2 decimals)."),RW_DUPLICATE_SKU:t("SKU ซ้ำ กรุณาเปลี่ยนรหัส","Duplicate SKU."),RW_DUPLICATE_NAME:t("ชื่อสินค้าซ้ำ กรุณาตรวจสอบ","Duplicate product name."),RW_CATALOG_NOT_ENABLED:t("ยังไม่สามารถบันทึกได้ในขณะนี้","Saving is currently unavailable."),RW_FORBIDDEN:t("ไม่มีสิทธิ์บันทึกสินค้า","Product saving is not permitted."),RW_BRANCH_SESSION_REQUIRED:t("กรุณาเข้าสู่สาขาที่ต้องการบันทึกสินค้า","Switch to the target branch session.")};return messages[code]??t("ไม่สามารถบันทึกสินค้าได้","Unable to save products.");}
 const prices=[["storePrice",t("ราคาขายหน้าร้าน","Store price")],["onlinePrice",t("ราคาขายออนไลน์","Online price")],["specialPrice",t("ราคาพิเศษ","Special price")],["wholesalePrice",t("ราคาขายส่ง","Wholesale price")]] as const;
 return <section className="rw-stock-layout flex h-full min-h-0 w-full flex-col overflow-y-auto bg-white text-slate-900">
 <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-4">
 <div><button type="button" disabled={busy||branchPending} onClick={back} className="mb-2 min-h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-800">{t("‹ กลับหน้าจัดการสินค้า","‹ Back to inventory")}</button><h2 className="text-xl font-extrabold">{t("เพิ่มสินค้าหลายรายการ · ค้าปลีก–ค้าส่ง","Bulk add products · Retail & wholesale")}</h2><p className="text-sm text-slate-600">{t("สาขา","Branch")}: {branchName}</p></div>
 <div className="flex flex-wrap items-end gap-2"><label className="grid gap-1 text-xs font-bold text-slate-700">{t("เลือกสาขา","Select branch")}<select aria-label={t("เลือกสาขา","Select branch")} value={nextBranchId} onChange={e=>setNextBranchId(e.target.value)} disabled={!canSelectBranch||busy||branchPending||uncertain||!!recoveryBatch} className={input+" min-w-[160px]"}>{branchOptions.map(b=><option key={b.id} value={b.id}>{b.name}{b.code?` (${b.code})`:""}</option>)}</select></label><button type="button" disabled={!canSelectBranch||busy||branchPending||uncertain||!!recoveryBatch||nextBranchId===branchId} onClick={switchBranch} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800 disabled:opacity-50">{branchPending?t("กำลังเปลี่ยน...","Switching..."):t("เลือกสาขา","Select")}</button><span className="self-center text-sm font-semibold tabular-nums">{rows.length} / {MAX_RW_BULK_ROWS} {t("รายการ","rows")}</span><button type="button" disabled={saveLocked||!enabled||(branchId!==sessionBranchId&&!delegatedCatalogAccess)||nextBranchId!==branchId} aria-label={blockedReason?t("บันทึกทั้งหมด — ","Save all — ")+blockedReason:undefined} title={blockedReason||undefined} onClick={()=>void save()} className="min-h-11 rounded-xl bg-blue-700 px-4 text-sm font-bold text-white disabled:opacity-50" style={{color:"#fff",backgroundColor:"#1d4ed8"}}>{openingMaster?t("กำลังเปิดชุด...","Opening batch..."):busy?t("กำลังดำเนินการ...","Working..."):recoveryBatch?t("ลองบันทึกชุดเดิมอีกครั้ง","Retry same batch"):t("บันทึกทั้งหมด","Save all")}</button></div>
 </header>
 <main className="space-y-3 p-3 sm:p-4">
 <section aria-label={t("นำเข้าสินค้าจาก CSV","Import products from CSV")} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
 <div className="grid gap-4 xl:grid-cols-2">
 <div className="min-w-0 space-y-3">
 <h3 className="text-sm font-extrabold text-slate-900">{t("แบบฟอร์มและนำเข้าสินค้า","Templates & import")}</h3>
 <div className="flex flex-wrap items-center gap-2">
 <button type="button" onClick={()=>void downloadTemplate()} disabled={busy||branchPending||batchEnabled&&(locked||nextBranchId!==branchId)} className="min-h-11 rounded-lg border border-blue-300 bg-white px-3 text-sm font-bold text-blue-900 disabled:opacity-50">{t("ดาวน์โหลด CSV ต้นแบบ","Download CSV template")}</button>
 {batchEnabled&&<button type="button" disabled={locked||nextBranchId!==branchId} onClick={()=>void downloadTemplate(true)} className="min-h-11 rounded-lg border border-blue-300 bg-white px-3 text-sm font-bold text-blue-900 disabled:opacity-50">{t("พิมพ์แบบฟอร์ม A4 พร้อมเลขชุด","Print A4 batch form")}</button>}
 </div>
 <label className="grid min-w-0 gap-1 text-xs font-bold text-slate-700">{t("อัปโหลดไฟล์ CSV","Upload CSV")}<input type="file" accept=".csv,text/csv" disabled={locked||nextBranchId!==branchId} onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value="";if(file)void loadCsv(file);}} className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white p-2 text-sm disabled:opacity-50"/></label>
 </div>
 {batchEnabled&&<div className="min-w-0 space-y-3 rounded-xl border border-blue-200 bg-blue-50 p-3">
 <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-extrabold text-blue-950">{t("เลขชุดเอกสาร","Document batch")}</h3>{masterEnabled&&<span className="rounded-lg bg-white px-3 py-1.5 text-sm font-bold tabular-nums text-blue-900">{t("ยอดสะสม","Cumulative rows")}: {totalRows??"—"}</span>}</div>
 <div className="flex flex-wrap items-end gap-2">
 <label className="grid min-w-[180px] flex-1 gap-1 text-xs font-bold text-slate-700">{t("เลขชุด / สแกนบาร์โค้ดเอกสาร","Batch / scan document barcode")}<input value={batchNo} disabled={locked} maxLength={16} onChange={e=>{setBatchNo(e.target.value.toUpperCase());setTotalRows(null);setOpenedMaster(null);setMasterError("");templateRequest.current=null;}} onKeyDown={e=>{if(masterEnabled&&e.key==="Enter"){e.preventDefault();void openMaster();}}} placeholder="RWB-000000000001" className={input+" font-mono font-bold"}/></label>
 {masterEnabled&&<button type="button" disabled={locked||nextBranchId!==branchId} aria-busy={openingMaster} onClick={()=>void openMaster()} className="min-h-10 whitespace-nowrap rounded-lg bg-blue-700 px-4 text-sm font-bold text-white disabled:opacity-50">{openingMaster?t("กำลังเปิดชุด...","Opening batch..."):t("เปิดชุดเดิม","Open master batch")}</button>}
 </div>
 {masterEnabled&&<><div aria-live="polite" aria-atomic="true" className="min-h-12 text-sm">
 {openingMaster?<div role="status" className="flex items-center gap-2 rounded-lg border border-blue-200 bg-white p-2 font-semibold text-blue-900"><span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-blue-200 border-t-blue-700"/>{t("กำลังตรวจสอบเลขชุด...","Checking batch...")}</div>:masterError?<div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2 font-semibold text-red-800">{masterError}</div>:openedMaster===batchNo?<div role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 p-2 text-emerald-900"><p className="font-bold">{t("เปิดชุดสำเร็จ","Batch opened")}: {openedMaster}</p><p className="text-xs">{t("เพิ่มรายการในตารางด้านล่างได้เลย ระบบจะนับลำดับต่อเมื่อบันทึก","Add rows below. The server assigns the next sequence when saved.")}</p></div>:<p className="rounded-lg bg-white p-2 text-slate-600">{t("สแกนบาร์โค้ดหรือกรอกเลขชุด แล้วกดเปิดชุดเดิม","Scan or enter the barcode, then open the batch.")}</p>}
 </div><p className="text-xs font-medium text-blue-900">{t("ถ่ายเอกสารได้ ใช้เลขชุดเดิมทุกใบ · บันทึกครั้งละไม่เกิน 50 รายการ","Photocopy the same barcode · Up to 50 rows per save")}</p></>}
 </div>}
 </div>
 <p className="mt-2 text-xs text-slate-700">{openingEnabled?t("UTF-8 · 50 รายการ · SKU ใหม่เท่านั้น · ยอดยกมาพร้อมหน่วยและต้นทุนต่อหน่วยจะบันทึกผ่านประวัติปรับสต๊อก · ตรวจสอบและยืนยันก่อนบันทึก","UTF-8 · 50 new SKUs · Opening quantities and unit costs post audited stock movements · Review and confirm before saving"):t("UTF-8 · ไม่เกิน 50 รายการต่อครั้ง · ตรวจสอบในตารางก่อนกดบันทึกทั้งหมด · เพิ่มใหม่เท่านั้น · ยอดสต๊อก/ต้นทุนในไฟล์รายงานเป็นข้อมูลอ้างอิง ไม่ถูกนำเข้า","UTF-8 · Max 50 rows · Review the table before saving · Create only · Report stock/cost values are not imported")}</p>
 
 </section>
 <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
 <label className="grid gap-1 text-xs font-bold">{t("ค่าเริ่มต้น SKU สำหรับแถวใหม่","Default SKU mode for new rows")}<select disabled={locked} value={defaultMode} onChange={e=>setDefaultMode(e.target.value as RwBulkRow["skuMode"])} className={input}><option value="auto">{t("รันอัตโนมัติ","Auto")}</option><option value="manual">{t("ใส่เอง","Manual")}</option><option value="both">{t("ทั้ง 2 แบบ","Both")}</option></select></label>
 <button type="button" disabled={locked} onClick={()=>{setRows(old=>old.map(r=>({...r,skuMode:defaultMode})));setError("");setErrorRow(0);}} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold">{t("ใช้โหมดกับทุกแถว","Apply mode to all")}</button>
 <label className="grid min-w-[170px] flex-1 gap-1 text-xs font-bold">{t("เพิ่มตัวเลือกหมวดหมู่","Add category option")}<input disabled={locked} maxLength={80} value={newCategory} onChange={e=>setNewCategory(e.target.value)} className={input} placeholder={t("ชื่อหมวดหมู่ใหม่","New category")}/></label>
 <button type="button" disabled={locked||!normalizeCategoryName(newCategory)} onClick={addCategory} className="min-h-10 rounded-lg border border-blue-300 bg-white px-3 text-xs font-bold text-blue-800">+ {t("เพิ่มหมวดหมู่","Add category")}</button>
 </div>
 <p className="text-xs text-slate-600">{t("รองรับ Code128 และเลขศูนย์นำหน้า · ทั้ง 2 แบบ: ใส่รหัสเอง หรือเว้นว่างเพื่อรันอัตโนมัติ · หมวดหมู่ใหม่จะบันทึกพร้อมสินค้า","Code128 and leading zeros preserved · Both: enter SKU or leave blank for auto · New categories saved with products.")}</p>
 {error&&<div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{errorRow>0?(th?"แถวที่ ":"Row ")+errorRow+": ":""}{error}{!uncertain&&!recoveryBatch&&<span> {t("ยังไม่มีรายการใดในการส่งครั้งนี้ถูกบันทึก","No row in this submission was saved.")}</span>}</div>}
 {saved&&<div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 p-3 font-semibold text-emerald-900"><span>{t("บันทึกสินค้าสำเร็จ","Products saved")}: {saved.length} {t("รายการ","items")} {batchNo&&" · "+batchNo}{savedRange&&" · "+savedRange.first+"–"+savedRange.last}</span>{masterEnabled&&batchNo&&<button type="button" disabled={busy||branchPending} onClick={()=>{setRows([blank(next.current++)]);setSaved(null);setSavedRange(null);setError("");setErrorRow(0);setRecoveryBatch(null);}} className="min-h-10 rounded-lg border border-emerald-300 bg-white px-3 text-sm">{t("เพิ่มรายการในชุดเดิม","Append to same batch")}</button>}<button type="button" disabled={!enabled||!canManage||busy||branchPending||(branchId!==sessionBranchId&&!delegatedCatalogAccess)||nextBranchId!==branchId} onClick={()=>{setRows([blank(next.current++)]);setBatchNo("");setOpenedMaster(null);setMasterError("");setTotalRows(null);setSavedRange(null);setRecoveryBatch(null);templateRequest.current=null;setSaved(null);setLocalCategories([]);setNewCategory("");setError("");setErrorRow(0);}} className="min-h-10 rounded-lg border border-emerald-300 bg-white px-3 text-sm disabled:opacity-50">{t("เพิ่มชุดใหม่","Start new batch")}</button></div>}
 <div className="max-h-[60dvh] overflow-auto rounded-xl border border-slate-200"><table className="w-full min-w-[1562px] table-fixed border-collapse text-left text-sm"><colgroup>{[52,240,152,208,84,120,96,112,112,112,112,76,86].map((width,i)=><col key={i} style={{width}}/>)}</colgroup><thead className="sticky top-0 z-10 bg-slate-100"><tr>{[t("ลำดับ","No."),"SKU / "+t("บาร์โค้ด","Barcode"),t("หมวดหมู่","Category"),t("ชื่อสินค้า","Product name"),t("สต๊อก","Stock"),t("หน่วย","Unit"),t("ต้นทุน","Cost"),...prices.map(x=>x[1]),t("แนะนำ","Recommended"),t("จัดการ","Actions")].map(h=><th key={h} className="border-b border-slate-200 px-2 py-3 text-xs font-bold leading-snug text-slate-700">{h}</th>)}</tr></thead><tbody>
 {rows.map((r,i)=><tr key={r.key} className={"align-middle "+(errorRow===i+1?"bg-red-50":"even:bg-slate-50")}><td className="border-b p-2 font-bold">{savedRange?savedRange.first+i:i+1}</td><td className="border-b p-2"><fieldset disabled={locked} className="grid gap-2"><legend className="sr-only">{t("โหมดบาร์โค้ดแถว","Barcode mode row")} {i+1}</legend><div className="flex flex-wrap gap-2 text-xs">{(["auto","manual","both"] as const).map((m,j)=><label key={m} className="flex items-center gap-1"><input type="radio" name={"sku-"+r.key} checked={r.skuMode===m} onChange={()=>update(r.key,{skuMode:m})}/>{[t("รันอัตโนมัติ","Auto"),t("ใส่เอง","Manual"),t("ทั้ง 2 แบบ","Both")][j]}</label>)}</div>{saved?<span className="font-mono font-bold">{saved[i]?.sku}</span>:r.skuMode!=="auto"?<input aria-label={"SKU "+(i+1)} value={r.sku} maxLength={40} onChange={e=>update(r.key,{sku:e.target.value})} className={input} placeholder={r.skuMode==="both"?t("เว้นว่างเพื่อรัน","Blank for auto"):t("ระบุรหัส","Enter SKU")}/>:<span className="text-xs text-slate-500">{t("ระบบจะสร้างรหัสเมื่อบันทึก","Generated on save")}</span>}</fieldset></td>
 <td className="border-b p-2"><select aria-label={t("หมวดหมู่แถว ","Category row ")+(i+1)} disabled={locked} value={r.category} onChange={e=>update(r.key,{category:e.target.value})} className={input}><option value="">{t("เลือกหมวดหมู่","Select category")}</option>{options.map(n=><option key={n} value={n}>{n}</option>)}</select></td>
 <td className="border-b p-2"><input aria-label={t("ชื่อสินค้าแถว ","Product name row ")+(i+1)} disabled={locked} maxLength={120} value={r.name} onChange={e=>update(r.key,{name:e.target.value})} className={input}/></td>
 <td className="border-b p-2 text-center tabular-nums"><span className="flex min-h-10 items-center justify-center rounded-lg bg-slate-100 px-1 text-sm font-semibold text-slate-800" title={t("ยอดยกมาจาก CSV หรือ 0 สำหรับสินค้าใหม่ ไม่ใช่ยอดสต๊อกปัจจุบัน","CSV opening quantity or zero for new products; not a current inventory balance.")}>{r.openingQuantity??0}</span></td><td className="border-b p-2">{unitOptions?<select aria-label={t("หน่วยแถว ","Unit row ")+(i+1)} disabled={locked} value={r.sellUnit??"ชิ้น"} onChange={e=>update(r.key,{sellUnit:e.target.value})} className={input+" min-w-[104px] pr-5"}>{unitOptions.map(u=><option key={u} value={u}>{u}</option>)}</select>:<span> {r.sellUnit??"ชิ้น"}</span>}</td><td className="border-b p-2 text-center">{r.openingUnitCost??"—"}</td>
 {prices.map(([k,label])=><td key={k} className="border-b p-2"><input aria-label={label+" "+(i+1)} disabled={locked} inputMode="decimal" value={r[k]} onChange={e=>update(r.key,{[k]:e.target.value})} className={input+" text-right tabular-nums"} placeholder={k==="storePrice"?"0.00":"—"}/></td>)}
 <td className="border-b p-2 text-center"><input type="checkbox" aria-label={t("สินค้าแนะนำแถว ","Recommended row ")+(i+1)} disabled={locked} checked={r.recommended} onChange={e=>update(r.key,{recommended:e.target.checked})}/></td><td className="border-b p-2">{saved?<span className="font-bold text-emerald-700">{t("สำเร็จ","Saved")}</span>:<button type="button" disabled={locked} onClick={()=>remove(r.key)} className="min-h-10 whitespace-nowrap rounded-lg border border-red-200 bg-white px-2 py-2 text-xs font-bold text-red-700 disabled:opacity-50">{t("ลบแถว","Remove")}</button>}</td></tr>)}
 </tbody></table></div>
 <div className="flex flex-wrap items-center gap-2"><button type="button" disabled={locked||rows.length>=MAX_RW_BULK_ROWS} onClick={()=>add(1)} className="min-h-11 rounded-xl border border-blue-300 bg-blue-50 px-4 font-bold text-blue-900">+ {t("เพิ่มรายการ","Add row")}</button><button type="button" disabled={locked||rows.length>=MAX_RW_BULK_ROWS} onClick={()=>add(5)} className="min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-bold">+ 5 {t("รายการ","rows")}</button><span className="text-xs text-slate-600">{openingEnabled?t("ยอดยกมาจาก CSV จะบันทึกเป็นรายการปรับสต๊อกของสินค้าใหม่เท่านั้น","CSV opening stock posts audited adjustments for new products only"):t("สินค้าใหม่เริ่มที่ 0 ตามหน่วยที่เลือก · จัดการจำนวนและต้นทุนแยกจากรายการสินค้า · ราคาออนไลน์/ขายส่งยังไม่เชื่อมการชำระเงิน","New SKU starts at zero · Manage quantities and costs separately after saving · Online/wholesale prices not yet connected to checkout.")}</span></div>
 </main></section>;
}
