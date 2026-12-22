"use client";
import {useEffect,useId,useRef,useState,useTransition} from "react";
import {createPortal} from "react-dom";
import {mergeCategoryNames,normalizeCategoryKey,normalizeCategoryName} from "@/lib/pos/category-normalization";
import {optimizeProductImage,productImageFormData,type OptimizedImage} from "@/lib/pos/product-image-optimizer";
import {useRouter} from "next/navigation";
import {isValidProductSku,normalizeProductSku,type ProductSkuMode} from "@/lib/product-sku";
import {RwMobileBarcodeCamera} from "@/components/pos-preview/rw-mobile-barcode-camera";
import {SuphalakProductPhotoPicker} from "@/components/pos-preview/suphalak-product-photo-picker";
import {RwBranchStockAdjustment} from "@/components/pos-preview/rw-branch-stock-adjustment";
import {parseRwCatalogCommand} from "@/lib/retail-wholesale/catalog-command";
export type RwCatalogEditorItem={is_active?:boolean;sell_unit?:string|null;id:string;sku:string|null;name:string;category:string|null;price:number;updated_at?:string;special_price?:number|null;rw_online_price?:number|null;rw_wholesale_price?:number|null;rw_cost?:number|null;rw_reference_cost?:number|null;stock_on_hand_units?:number|null;is_recommended?:boolean;rw_thumbnail?:string|null};
type Props={suphalakBranch002PhotoPicker?:boolean;delegatedCatalogAccess?:boolean;stockAdjustmentEnabled?:boolean;portrait?:boolean;referenceCostEnabled?:boolean;initialSku?:string;unitOptions?:string[]|null;th:boolean;branchId:string;categories:{name:string;productCount:number}[];product?:RwCatalogEditorItem;disabled?:boolean;enabled:boolean;buttonLabel?:string;triggerClassName?:string;triggerContent?:React.ReactNode;onFindExisting?:(sku:string)=>void};
const field="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
export function RwProductPopup({delegatedCatalogAccess=false,suphalakBranch002PhotoPicker=false,stockAdjustmentEnabled=false,portrait=false,referenceCostEnabled=false,initialSku="",th,branchId,categories,unitOptions=null,product:initialProduct,disabled=false,enabled,buttonLabel,onFindExisting,triggerClassName,triggerContent}:Props){
 const router=useRouter(),t=(a:string,b:string)=>th?a:b;
 const stockTrigger=useRef<HTMLButtonElement>(null);
 const [stockEditorMounted,setStockEditorMounted]=useState(false);
 const [stockUncertain,setStockUncertain]=useState(false);
 const [stockRefreshing,refreshStock]=useTransition();
 const dialogId=useId(),formRef=useRef<HTMLFormElement|null>(null),triggerRef=useRef<HTMLButtonElement|null>(null);
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const [sellUnit,setSellUnit]=useState("ชิ้น");
 const [conflictSku,setConflictSku]=useState("");
 const [recoveredProduct,setRecoveredProduct]=useState<RwCatalogEditorItem|null>(null);
 const [conflictProduct,setConflictProduct]=useState<RwCatalogEditorItem|null>(null);
 const product=recoveredProduct??initialProduct;
 const [skuEdit,setSkuEdit]=useState(false);
 const skuInput=useRef<HTMLInputElement>(null);
 const barcodeEditable=!product||skuEdit;
 const [name,setName]=useState(""),[category,setCategory]=useState(""),[sku,setSku]=useState(""),[mode,setMode]=useState<ProductSkuMode>("auto");
 const [cost,setCost]=useState("");
 const [store,setStore]=useState("0"),[online,setOnline]=useState(""),[special,setSpecial]=useState(""),[wholesale,setWholesale]=useState(""),[recommended,setRecommended]=useState(false);
 const [addedCategories,setAddedCategories]=useState<string[]>([]),[addingCategory,setAddingCategory]=useState(false),[newCategory,setNewCategory]=useState("");
 const [image,setImage]=useState<OptimizedImage|null>(null),[preview,setPreview]=useState(""),[imageBusy,setImageBusy]=useState(false),[savedId,setSavedId]=useState<string|null>(null),[categoryBusy,setCategoryBusy]=useState(false);
 const running=useRef(false),categoryRunning=useRef(false),imageRunning=useRef(false),fileInput=useRef<HTMLInputElement|null>(null);
 const categoryNames=mergeCategoryNames([...categories.map(c=>c.name),...addedCategories,product?.category??""],th?"th":"en");
 const selectedCategory=categoryNames.find(n=>normalizeCategoryKey(n)===normalizeCategoryKey(category))??"";
 const locked=busy||!!savedId;
 const imageScopeBlocked=delegatedCatalogAccess&&!suphalakBranch002PhotoPicker;
 // The server snapshot is authoritative; never resurrect a locally cached quantity.
 const stockChoice=initialProduct?.is_active===true?{...initialProduct,is_active:true}:null;
 const canEditStock=stockAdjustmentEnabled&&!!stockChoice&&!disabled&&product?.id===stockChoice.id;
 useEffect(()=>{if(!open)return;const previous=document.body.style.overflow;document.body.style.overflow="hidden";const trigger=triggerRef.current;const frame=requestAnimationFrame(()=>formRef.current?.querySelector<HTMLElement>(`[data-rw-initial-focus]`)?.focus());
 const keydown=(event:KeyboardEvent)=>{if(document.querySelector("dialog[data-rw-stock-adjustment][open]"))return;if(event.key==="Escape"){event.preventDefault();if(!running.current&&!categoryRunning.current&&!imageRunning.current)formRef.current?.querySelector<HTMLButtonElement>("[data-rw-close]")?.click();return;}if(event.key!=="Tab")return;const items=Array.from(formRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled):not([type="hidden"]),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]')??[]).filter(el=>!el.matches(":disabled")&&el.tabIndex>=0&&el.getClientRects().length>0);if(!items.length){event.preventDefault();formRef.current?.focus();return;}const first=items[0],last=items[items.length-1];if(event.shiftKey&&(document.activeElement===first||!formRef.current?.contains(document.activeElement))){event.preventDefault();last.focus();}else if(!event.shiftKey&&(document.activeElement===last||!formRef.current?.contains(document.activeElement))){event.preventDefault();first.focus();}};document.addEventListener("keydown",keydown);return()=>{cancelAnimationFrame(frame);document.body.style.overflow=previous;document.removeEventListener("keydown",keydown);trigger?.focus();};},[open]);
 useEffect(()=>{if(!image){setPreview("");return;}const url=URL.createObjectURL(image.display);setPreview(url);return()=>URL.revokeObjectURL(url);},[image]);
 async function addCategory(){
  if(categoryRunning.current||running.current||imageRunning.current||busy||!enabled||disabled||savedId)return;
  const value=normalizeCategoryName(newCategory);if(!value||value.length>80){setError(t("กรุณากรอกชื่อหมวดหมู่ไม่เกิน 80 ตัวอักษร","Enter a category name of up to 80 characters."));return;}
  const existing=categoryNames.find(n=>normalizeCategoryKey(n)===normalizeCategoryKey(value));
  if(existing){setCategory(existing);setAddingCategory(false);setNewCategory("");setError("");return;}
  if(delegatedCatalogAccess){setAddedCategories(old=>mergeCategoryNames([...old,value],th?"th":"en"));setCategory(value);setNewCategory("");setAddingCategory(false);setError("");return;}
  categoryRunning.current=true;setCategoryBusy(true);setError("");
  try{const r=await fetch("/api/backoffice/catalog",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"create_category",branch_id:branchId,name:value})});
   const j=await r.json();if(!r.ok||j.error||j.data?.persisted!==true)throw Error(j.error?.message??t("ไม่สามารถบันทึกหมวดหมู่ลงระบบได้","Category was not saved to the registry."));
   const next=normalizeCategoryName(j.data.category?.name??value);
   setAddedCategories(old=>mergeCategoryNames([...old,next],th?"th":"en"));setCategory(next);setNewCategory("");setAddingCategory(false);router.refresh();
  }catch(e){setError(e instanceof Error?e.message:t("เพิ่มหมวดหมู่ไม่สำเร็จ","Unable to add category."));}finally{categoryRunning.current=false;setCategoryBusy(false);}
 }
 async function chooseImage(file:File|null){
  if(imageScopeBlocked||!file||imageRunning.current||running.current||categoryRunning.current||busy||!enabled||disabled)return;
  imageRunning.current=true;setImageBusy(true);setError("");
  try{setImage(await optimizeProductImage(file));}catch(e){setImage(null);setError(e instanceof Error?e.message:t("ปรับรูปไม่สำเร็จ","Image optimization failed."));}finally{imageRunning.current=false;setImageBusy(false);if(fileInput.current)fileInput.current.value="";}
 }
 async function uploadImage(id:string,optimized:OptimizedImage){
  const r=await fetch("/api/pos/product-media/"+encodeURIComponent(id),{method:"POST",credentials:"include",body:productImageFormData(branchId,optimized)});
  const j=await r.json();if(!r.ok||j.error||!j.data?.asset)throw Error(j.error?.message??t("อัปโหลดรูปไม่สำเร็จ","Image upload failed."));
 }
 function loadFields(item?:RwCatalogEditorItem){
  setConflictSku("");setConflictProduct(null);setSkuEdit(false);setAddedCategories([]);setAddingCategory(false);setNewCategory("");setImage(null);setSavedId(null);setName(item?.name??"");setSellUnit(item?.sell_unit?.trim()||"ชิ้น");setCategory(item?.category??"");setSku(item?.sku??initialSku);setMode(item||portrait?"manual":"auto");setCost(String(item?.rw_reference_cost??""));setStore(String(item?.price??0));setOnline(String(item?.rw_online_price??""));setSpecial(String(item?.special_price??""));setWholesale(String(item?.rw_wholesale_price??""));setRecommended(item?.is_recommended===true);setError("");setOpen(true);
 }
 const reset=()=>{if(stockAdjustmentEnabled)setStockEditorMounted(true);setRecoveredProduct(null);loadFields(initialProduct);};
 function openExistingEditor(){
  if(!conflictProduct||(product&&product.id!==conflictProduct.id)||busy||categoryBusy||imageBusy||running.current||categoryRunning.current||imageRunning.current||!enabled||disabled)return;
  // Explicit operator choice: replace the unsaved create draft with stored data,
  // not an upsert. Never overwrite existing product or stock automatically.
  const item=conflictProduct;setRecoveredProduct(item);loadFields(item);
 }

 async function save(e:React.FormEvent){e.preventDefault();if(stockUncertain||running.current||imageRunning.current||categoryRunning.current||addingCategory||!enabled||disabled)return;running.current=true;setBusy(true);setError("");setConflictSku("");setConflictProduct(null);
 let id=savedId;
 let evidence="";
 try{
  if(!id){
   const input={action:product?"edit":"create",branchId,productId:product?.id??null,expectedUpdatedAt:product?.updated_at??null,skuMode:mode,sku,...(product&&skuEdit?{skuEdit:true as const}:{}),name,category:selectedCategory,storePrice:store,onlinePrice:online,specialPrice:special,wholesalePrice:wholesale,recommended,...(referenceCostEnabled&&cost!==""&&cost!==String(product?.rw_reference_cost??"")?{referenceCost:cost}:{}),...(unitOptions&&(!product||sellUnit!==product.sell_unit)?{sellUnit}: {})};
   parseRwCatalogCommand(input,()=>"VALIDATION-ONLY");
   const r=await fetch("/api/backoffice/rw-catalog",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});const j=await r.json();if(!r.ok||j.error||typeof j.data?.id!=="string"){
    const submitted=typeof j.error?.submittedSku==="string"?j.error.submittedSku:"";
    if(submitted&&isValidProductSku(submitted))evidence=t("รหัสที่ส่งจริง: ","Submitted SKU: ")+submitted;
    const existing=j.error?.existingProduct;
    if(j.error?.code==="RW_DUPLICATE_SKU"&&typeof existing?.sku==="string"&&typeof existing?.name==="string"){
     evidence+=(evidence?" · ":"")+t("สินค้าเดิม: ","Existing product: ")+existing.name+" ("+existing.sku+")"+(existing.active===false?t(" · ไม่เปิดใช้งาน/เก็บถาวร"," · inactive/archived"):"");
     if(existing.active===true&&!product){
      setConflictSku(existing.sku);
      const item=j.error?.editProduct;
      if(item&&typeof item.id==="string"&&typeof item.updated_at==="string"&&typeof item.name==="string"&&item.sku===existing.sku&&Number.isFinite(item.price))setConflictProduct(item as RwCatalogEditorItem);
     }
    }
    if(j.error?.code==="RW_CATALOG_CONFLICT"&&product){
     const item=j.error?.editProduct;
     if(item&&item.id===product.id&&typeof item.updated_at==="string"&&typeof item.name==="string"&&Number.isFinite(item.price))setConflictProduct(item as RwCatalogEditorItem);
    }
    throw Error(j.error?.code??"RW_CATALOG_UNAVAILABLE");
   }
   id=j.data.id as string;setSavedId(id);
  }
  if(image)await uploadImage(id,image);
  setOpen(false);router.refresh();
 }catch(e){const raw=e instanceof Error?e.message:"RW_CATALOG_UNAVAILABLE";const messages:Record<string,string>={RW_COST_UNAVAILABLE:t("ยังไม่สามารถบันทึกต้นทุนอ้างอิงได้ กรุณาติดต่อ IT","Reference cost saving is unavailable; contact IT."),RW_INVALID_CATALOG:t("กรุณาตรวจสอบชื่อ หมวดหมู่ SKU และราคา (ทศนิยมไม่เกิน 2 ตำแหน่ง)","Check name, category, SKU and prices (max 2 decimals)."),RW_DUPLICATE_SKU:t("บาร์โค้ดนี้มีสินค้าอยู่แล้วในสาขา กรุณาตรวจสอบรายการเดิม","This barcode belongs to an existing product in this branch."),RW_SKU_CONFLICT_UNVERIFIED:t("บันทึกไม่สำเร็จ แต่ไม่พบสินค้าเดิมที่ใช้รหัสนี้ กรุณารีเฟรชและลองใหม่ หากยังขึ้นข้อความเดิมให้แจ้ง IT","Save rejected but no existing SKU was found. Refresh and retry; contact IT if it persists."),RW_DUPLICATE_NAME:t("ชื่อสินค้านี้มีอยู่แล้ว","This product name already exists."),RW_BARCODE_HISTORY_REVIEW:t("สินค้านี้มีประวัติธุรกรรมหรือคลังสินค้า ต้องตรวจสอบก่อนเปลี่ยนบาร์โค้ด","This SKU has transaction or warehouse history and requires review before changing."),RW_OPENING_COST_PENDING:t("สินค้านี้รอกำหนดต้นทุน กรุณาดำเนินการให้เสร็จก่อนแก้บาร์โค้ด","Resolve the pending opening cost before changing the barcode."),RW_CATALOG_CONFLICT:t("ข้อมูลสินค้ามีการเปลี่ยนแปลง กรุณาปิดและโหลดใหม่","Product changed. Close and reload."),RW_MAPPING_REVIEW:t("ต้องตรวจสอบการผูกสต๊อกของสินค้านี้ก่อน","Stock mapping requires review."),RW_CATALOG_UNAVAILABLE:t("ไม่สามารถบันทึกสินค้าได้ กรุณาลองใหม่","Unable to save product. Try again."),RW_CATALOG_NOT_ENABLED:t("ร้านนี้ยังไม่ได้เปิดสิทธิ์บันทึกสินค้า","Product saving is not enabled for this store."),RW_BRANCH_SESSION_REQUIRED:t("กรุณาเข้าสู่สาขาที่ต้องการจัดการสินค้า","Switch to the target branch session."),RW_FORBIDDEN:t("ไม่มีสิทธิ์บันทึกสินค้า","Product saving is not permitted.")};const msg=Object.hasOwn(messages,raw)?messages[raw]:t("ไม่สามารถดำเนินการได้ กรุณาลองใหม่","Unable to complete the operation. Try again.");setError(id?t("บันทึกสินค้าแล้ว แต่อัปโหลดรูปไม่สำเร็จ สามารถลองอัปโหลดอีกครั้งหรือปิดเพื่อบันทึกเฉพาะสินค้า: ","Product saved; image upload failed. Retry or close to keep the product: ")+msg:msg+(evidence?" · "+evidence:""));}
 finally{setBusy(false);running.current=false;}}
 function close(){if(running.current||categoryRunning.current||imageRunning.current||busy||categoryBusy||imageBusy)return;setOpen(false);if(savedId)router.refresh();}

 return <>{stockEditorMounted&&stockChoice&&stockAdjustmentEnabled&&<div hidden><RwBranchStockAdjustment th={th} branchId={branchId} products={[stockChoice]} preferred={stockChoice} enabled={!disabled} targetCount triggerRef={stockTrigger} onUncertainChange={setStockUncertain} onReconciled={()=>refreshStock(()=>router.refresh())}/></div>}<button data-rw-key={initialProduct?undefined:"E"} aria-keyshortcuts={initialProduct?undefined:"E"} ref={triggerRef} type="button" disabled={disabled||!enabled} onClick={reset} className={triggerClassName??(initialProduct?"min-h-8 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-900 disabled:opacity-50":"min-h-10 rounded-xl bg-blue-700 px-4 text-sm font-bold text-white disabled:opacity-50")} style={triggerClassName||initialProduct?undefined:{color:"#fff",backgroundColor:"#1d4ed8"}}>{triggerContent??buttonLabel??(initialProduct?t("แก้ไข","Edit"):t("เพิ่มสินค้า","Add product"))}{!initialProduct&&!portrait&&<kbd aria-hidden="true" className="ml-1.5 rounded border border-current px-1 text-xs">E</kbd>}</button>
 {open&&createPortal(<div role="presentation" className="fixed inset-0 z-[180] grid place-items-center bg-slate-900/50 p-2 sm:p-4"><form ref={formRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={dialogId} onSubmit={save} className="flex max-h-[94dvh] w-full min-w-0 max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl text-slate-900">
 <div className="flex shrink-0 justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5"><div><h3 id={dialogId} className="text-lg font-extrabold sm:text-xl">{product?t("แก้ไขสินค้า · ค้าปลีก–ค้าส่ง","Edit retail & wholesale product"):t("เพิ่มสินค้า · ค้าปลีก–ค้าส่ง","Add retail & wholesale product")}</h3><p className="text-sm text-slate-600">{t("สต๊อกแยกตาม SKU โดยไม่ต้องกำหนดสูตรวัตถุดิบ","Stock per SKU, no ingredient recipe setup")}</p></div><button data-rw-close type="button" disabled={busy||categoryBusy||imageBusy} onClick={close} className="h-10 shrink-0 rounded-lg border px-3 text-sm">{t("ปิด","Close")}</button></div>
 <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-5"><div className="grid gap-4 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 sm:p-4 lg:grid-cols-3">
 <div className="grid content-start gap-1 text-sm font-semibold"><label htmlFor={dialogId+"-category"}>{t("หมวดหมู่","Category")}</label>
 <select id={dialogId+"-category"} data-rw-initial-focus required={!addingCategory} disabled={locked||categoryBusy} className={field} value={addingCategory?"":selectedCategory} onChange={e=>{setCategory(e.target.value);setAddingCategory(false);}}><option value="">{t("เลือกหมวดหมู่","Select category")}</option>{categoryNames.map(n=><option key={n} value={n}>{n}</option>)}</select>
 {!addingCategory?<button type="button" disabled={locked||categoryBusy||!enabled||disabled} onClick={()=>{setAddingCategory(true);setNewCategory("");}} className="justify-self-start text-xs font-bold text-blue-700">+ {t("เพิ่มหมวดหมู่ใหม่","Add new category")}</button>:<div className="grid gap-2"><input aria-label={t("ชื่อหมวดหมู่ใหม่","New category name")} value={newCategory} onChange={e=>setNewCategory(e.target.value)} maxLength={80} disabled={categoryBusy||locked} className={field} placeholder={t("ชื่อหมวดหมู่ใหม่","New category name")}/><div className="flex flex-wrap gap-2"><button type="button" disabled={categoryBusy||locked||!enabled||disabled} onClick={()=>void addCategory()} className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-bold text-white" style={{color:"#fff",backgroundColor:"#1d4ed8"}}>{categoryBusy?"...":delegatedCatalogAccess?t("เพิ่มพร้อมบันทึกสินค้า","Add on product save"):t("บันทึกหมวดหมู่","Save category")}</button><button type="button" disabled={categoryBusy} onClick={()=>{setAddingCategory(false);setNewCategory("");}} className="rounded-lg border px-3 py-2 text-xs">{t("ยกเลิก","Cancel")}</button></div></div>}
 </div>
 <label className="grid content-start gap-1 text-sm font-semibold">{t("ชื่อสินค้า","Product name")}<input disabled={locked} required maxLength={120} className={field} value={name} onChange={e=>setName(e.target.value)}/></label>
 <fieldset disabled={locked||disabled||!enabled} className="min-w-0 rounded-lg border border-blue-200 bg-blue-50 p-3"><legend className="px-1 text-sm font-bold text-blue-900">SKU / {t("บาร์โค้ดสินค้า","Barcode")}</legend>
 {product?<label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={skuEdit} className="h-5 w-5 shrink-0" onChange={e=>{setSkuEdit(e.target.checked);setMode("manual");if(!e.target.checked)setSku(product.sku??"");setError("");}}/>{t("แก้ไขบาร์โค้ด","Edit barcode")}</label>:<div className="flex flex-wrap gap-2 text-xs">{(["auto","manual","both"] as const).map((m,i)=><label key={m} className="flex min-h-9 items-center gap-1"><input type="radio" name="rw-sku-mode" checked={mode===m} onChange={()=>setMode(m)}/>{[t("รันอัตโนมัติ","Auto"),t("ใส่เอง","Manual"),t("ทั้ง 2 แบบ","Both")][i]}</label>)}</div>}
 {mode!=="auto"&&<div className="mt-2 grid min-w-0 gap-2">
 <div className="flex min-w-0 items-center gap-2"><input ref={skuInput} aria-label={t("SKU / บาร์โค้ดสินค้า","SKU / Barcode")} required={mode==="manual"} readOnly={!barcodeEditable} maxLength={40} autoComplete="off" autoCapitalize="characters" spellCheck={false} className={field+" min-w-0 flex-1"+(!barcodeEditable?" bg-slate-100":"")} value={sku} onChange={e=>setSku(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault();}}/>
 {barcodeEditable&&<button type="button" className="min-h-11 shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold" aria-label={t("ล้างบาร์โค้ด","Clear barcode")} onClick={()=>{setSku("");skuInput.current?.focus();}}>{t("ล้าง","Clear")}</button>}</div>
 {barcodeEditable&&<RwMobileBarcodeCamera th={th} disabled={locked||disabled||!enabled} onScan={raw=>{const value=normalizeProductSku(raw);if(!isValidProductSku(value)){setError(t("บาร์โค้ดไม่ถูกต้อง กรุณาสแกนใหม่หรือกรอกเอง","Invalid barcode. Scan again or enter it manually."));return;}setSku(value);setError("");}}/>}
 </div>}
 <p className="mt-2 text-xs text-slate-600">{product?t("ติ๊กแก้ไขเพื่อล้าง พิมพ์ หรือสแกนรหัสใหม่ • ไม่เปลี่ยนจำนวนสต๊อก","Enable editing to clear, type or scan a new code. Stock quantity is unchanged."):t("รองรับ Code128 และเลขศูนย์นำหน้า","Code128 and leading zeros supported")}</p></fieldset>
 <div className="grid gap-1 text-sm font-semibold"><span>{t("จำนวนสต๊อก","Stock quantity")} ({sellUnit})</span>{canEditStock?<button type="button" disabled={locked||categoryBusy||imageBusy||stockRefreshing} onClick={()=>stockTrigger.current?.click()} className={field+" flex items-center justify-between gap-2 text-left border-blue-300"}><span>{stockChoice?.stock_on_hand_units??"—"}</span><span className="text-xs text-blue-700">{stockRefreshing?t("กำลังโหลดจำนวนล่าสุด","Refreshing stock"):stockUncertain?t("ตรวจสอบคำขอเดิม","Reconcile request"):t("แก้ไขจำนวน","Edit quantity")}</span></button>:<input aria-label={t("จำนวนสต๊อก","Stock quantity")} readOnly value={product?String(product.stock_on_hand_units??"—"):"0"} className={field+" bg-slate-100"}/>}</div>
 {unitOptions&&<label className="grid gap-1 text-sm font-semibold">{t("หน่วยนับสินค้า","Product unit")}<select className={field} value={sellUnit} disabled={locked} onChange={e=>setSellUnit(e.target.value)}>{Array.from(new Set([...unitOptions,sellUnit])).map(u=><option key={u} value={u}>{u}</option>)}</select><span className="text-xs text-slate-500">{t("เปลี่ยนชื่อหน่วย ไม่แปลงจำนวนสต๊อกหรือราคา","Unit label only; no stock or price conversion.")}</span></label>}
 <label className="grid gap-1 text-sm font-semibold">{t("ราคาต้นทุนอ้างอิงต่อหน่วย (บาท)","Reference unit cost (THB)")}<input disabled={locked||!referenceCostEnabled} inputMode="decimal" maxLength={13} className={field} value={cost} onChange={e=>setCost(e.target.value)} placeholder="—"/><span className="text-xs text-slate-600">{referenceCostEnabled?t("เว้นว่างเพื่อไม่เปลี่ยนต้นทุนอ้างอิง · ต้นทุนเฉลี่ยสต๊อก: ","Leave blank to keep reference cost · Inventory average: ")+String(product?.rw_cost??"—"):t("ยังไม่ได้เปิดสิทธิ์บันทึกต้นทุนอ้างอิง","Reference cost saving is not enabled")}</span></label>
 <label className="grid gap-1 text-sm font-semibold">{t("ราคาขายหน้าร้าน","Store price")}<input disabled={locked} required inputMode="decimal" className={field} value={store} onChange={e=>setStore(e.target.value)}/></label>
 <label className="grid gap-1 text-sm font-semibold">{t("ราคาขายออนไลน์","Online price")}<input disabled={locked} inputMode="decimal" className={field} value={online} onChange={e=>setOnline(e.target.value)} placeholder="—"/></label>
 <label className="grid gap-1 text-sm font-semibold text-amber-800">{t("ราคาพิเศษ","Special price")}<input disabled={locked} inputMode="decimal" className={field} value={special} onChange={e=>setSpecial(e.target.value)} placeholder="—"/></label>
 <label className="grid gap-1 text-sm font-semibold">{t("ราคาขายส่ง","Wholesale price")}<input disabled={locked} inputMode="decimal" className={field} value={wholesale} onChange={e=>setWholesale(e.target.value)} placeholder="—"/></label>
 <label className="flex items-center gap-2 text-sm"><input disabled={locked} type="checkbox" checked={recommended} onChange={e=>setRecommended(e.target.checked)}/>{t("สินค้าแนะนำ","Recommended")}</label>
 <div className="grid gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:col-span-2 lg:col-span-3"><div className="text-sm font-semibold">{t("รูปสินค้า","Product image")}</div><div className="flex flex-wrap items-center gap-3">
 <div className="grid h-24 w-24 shrink-0 place-items-center overflow-hidden rounded-lg border bg-slate-50">{(preview||product?.rw_thumbnail)?<img src={preview||product?.rw_thumbnail||""} alt={t("ตัวอย่างรูปสินค้า","Product image preview")} className="h-full w-full object-contain"/>:<span className="text-xs text-slate-500">{t("ยังไม่มีรูป","No image")}</span>}</div>
 <div className="min-w-0 flex-1 space-y-2">{suphalakBranch002PhotoPicker?<SuphalakProductPhotoPicker th={th} disabled={imageScopeBlocked||busy||categoryBusy||imageBusy||!enabled||disabled} onFile={file=>void chooseImage(file)} onPickerError={setError}/>:<>{portrait&&<label className="relative flex min-h-11 items-center justify-center overflow-hidden rounded-xl bg-blue-700 text-sm font-bold text-white">
 {t("ถ่ายรูปสินค้า","Take photo")}
 <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" disabled={delegatedCatalogAccess||locked||imageBusy||disabled||!enabled} className="absolute inset-0 h-full w-full opacity-0" onChange={event=>{const camera=event.currentTarget;const file=camera.files?.[0];camera.value="";if(file)void chooseImage(file);}}/>
 </label>}<input ref={fileInput} aria-label={t("เลือกรูปสินค้า","Choose product image")} type="file" accept="image/jpeg,image/png,image/webp" disabled={delegatedCatalogAccess||busy||imageBusy||!enabled||disabled} onChange={e=>void chooseImage(e.target.files?.[0]??null)} className="block w-full text-xs text-slate-700"/></>}
 {imageScopeBlocked?<p className="text-xs text-slate-600">{t("กรุณาเข้าสาขาปลายทางเพื่อเปลี่ยนรูปสินค้า","Sign in to the target branch to change product images.")}</p>:imageBusy?<p role="status" className="text-xs">{t("กำลังปรับขนาดรูป","Optimizing image")}</p>:image?<p className="text-xs text-slate-600">{image.displayWidth} × {image.displayHeight} px · {Math.ceil((image.display.size+image.thumbnail.size)/1024)} KB {t("รวมรูปย่อ","including thumbnail")}</p>:<p className="text-xs text-slate-600">{t("JPG / PNG / WebP ไม่เกิน 20 MB · ระบบปรับขนาดและบีบอัดอัตโนมัติ","JPG / PNG / WebP up to 20 MB · Automatically resized and compressed")}</p>}
 {image&&<button type="button" disabled={busy||imageBusy} onClick={()=>setImage(null)} className="text-xs font-semibold text-red-700">{t("นำรูปที่เลือกออก","Clear selected image")}</button>}</div></div></div>
 </div><p className="mt-3 text-xs text-slate-600">{t("ต้นทุนอ้างอิงใช้ประเมินกำไรเท่านั้น สต๊อกและต้นทุนเฉลี่ยเปลี่ยนจากการรับเข้า/ปรับยอดที่ตรวจสอบได้ · ราคาออนไลน์และขายส่งยังไม่เชื่อมระบบคิดเงิน","Reference cost is for margin estimates only. Stock and average cost change only through verified receipts/adjustments. Online and wholesale prices are not yet connected to checkout.")}</p>
 </div><div className="shrink-0 border-t border-slate-200 bg-white px-3 py-3 sm:px-5">{error&&<div role="alert" className="mb-2 rounded bg-red-50 p-2 text-sm text-red-800 break-words">{error}{conflictProduct&&(!product||product.id===conflictProduct.id)&&<button type="button" disabled={busy||categoryBusy||imageBusy} onClick={openExistingEditor} className="mt-2 block min-h-11 rounded-lg bg-blue-700 px-3 font-bold text-white">{(product?t("โหลดข้อมูลล่าสุด (แทนที่ข้อมูลที่ยังไม่บันทึก)","Reload latest saved values (discard unsaved changes)"):t("เปิดแก้ไขสินค้าเดิม (ใช้ข้อมูลที่บันทึกไว้)","Edit existing product (load saved values)"))}</button>}{conflictSku&&!conflictProduct&&onFindExisting&&<button type="button" disabled={busy} onClick={()=>{close();onFindExisting(conflictSku);}} className="mt-2 block min-h-10 rounded border border-blue-300 bg-white px-3 font-bold text-blue-800">{t("ค้นหาสินค้าเดิม","Find existing product")}</button>}</div>}
 <div className="flex justify-end gap-2"><button type="button" disabled={busy||categoryBusy||imageBusy} onClick={close} className="rounded-lg border px-4 py-2 text-sm">{t("ยกเลิก","Cancel")}</button><button type="submit" disabled={stockUncertain||busy||categoryBusy||imageBusy||addingCategory||!enabled||disabled} title={!enabled?t("ยังไม่ได้เปิดสิทธิ์บันทึกสินค้า","Product saving is not enabled"):undefined} className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy?t("กำลังบันทึก","Saving"):savedId?t("บันทึกรูปอีกครั้ง","Retry image upload"):t("บันทึกสินค้า","Save product")}</button></div></div></form></div>,document.body)}</>;
}
