"use client";
import {useEffect,useId,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {mergeCategoryNames,normalizeCategoryKey,normalizeCategoryName} from "@/lib/pos/category-normalization";
import {optimizeProductImage,productImageFormData,type OptimizedImage} from "@/lib/pos/product-image-optimizer";
import {useRouter} from "next/navigation";
import {type ProductSkuMode} from "@/lib/product-sku";
import {parseRwCatalogCommand} from "@/lib/retail-wholesale/catalog-command";
type Item={id:string;sku:string|null;name:string;category:string|null;price:number;updated_at?:string;special_price?:number|null;rw_online_price?:number|null;rw_wholesale_price?:number|null;rw_cost?:number|null;stock_on_hand_units?:number|null;is_recommended?:boolean;rw_thumbnail?:string|null};
type Props={th:boolean;branchId:string;categories:{name:string;productCount:number}[];product?:Item;disabled?:boolean;enabled:boolean;buttonLabel?:string};
const field="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
export function RwProductPopup({th,branchId,categories,product,disabled=false,enabled,buttonLabel}:Props){
 const router=useRouter(),t=(a:string,b:string)=>th?a:b;
 const dialogId=useId(),formRef=useRef<HTMLFormElement|null>(null),triggerRef=useRef<HTMLButtonElement|null>(null),pendingRef=useRef(false);
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const [name,setName]=useState(""),[category,setCategory]=useState(""),[sku,setSku]=useState(""),[mode,setMode]=useState<ProductSkuMode>("auto");
 const [store,setStore]=useState("0"),[online,setOnline]=useState(""),[special,setSpecial]=useState(""),[wholesale,setWholesale]=useState(""),[recommended,setRecommended]=useState(false);
 const [addedCategories,setAddedCategories]=useState<string[]>([]),[addingCategory,setAddingCategory]=useState(false),[newCategory,setNewCategory]=useState("");
 const [image,setImage]=useState<OptimizedImage|null>(null),[preview,setPreview]=useState(""),[imageBusy,setImageBusy]=useState(false),[savedId,setSavedId]=useState<string|null>(null),[categoryBusy,setCategoryBusy]=useState(false);
 const running=useRef(false),categoryRunning=useRef(false),imageRunning=useRef(false),fileInput=useRef<HTMLInputElement|null>(null);
 const categoryNames=mergeCategoryNames([...categories.map(c=>c.name),...addedCategories,product?.category??""],th?"th":"en");
 const selectedCategory=categoryNames.find(n=>normalizeCategoryKey(n)===normalizeCategoryKey(category))??"";
 const locked=busy||!!savedId;
 pendingRef.current=busy||categoryBusy||imageBusy;
 useEffect(()=>{if(!open)return;const previous=document.body.style.overflow;document.body.style.overflow="hidden";const trigger=triggerRef.current;const frame=requestAnimationFrame(()=>formRef.current?.querySelector<HTMLElement>(`[data-rw-initial-focus]`)?.focus());
 const keydown=(event:KeyboardEvent)=>{if(event.key==="Escape"){event.preventDefault();if(!pendingRef.current)formRef.current?.querySelector<HTMLButtonElement>("[data-rw-close]")?.click();return;}if(event.key!=="Tab")return;const items=Array.from(formRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled):not([type="hidden"]),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]')??[]).filter(el=>el.getClientRects().length>0);if(!items.length)return;const first=items[0],last=items[items.length-1];if(event.shiftKey&&(document.activeElement===first||!formRef.current?.contains(document.activeElement))){event.preventDefault();last.focus();}else if(!event.shiftKey&&(document.activeElement===last||!formRef.current?.contains(document.activeElement))){event.preventDefault();first.focus();}};document.addEventListener("keydown",keydown);return()=>{cancelAnimationFrame(frame);document.body.style.overflow=previous;document.removeEventListener("keydown",keydown);trigger?.focus();};},[open]);
 useEffect(()=>{if(!image){setPreview("");return;}const url=URL.createObjectURL(image.display);setPreview(url);return()=>URL.revokeObjectURL(url);},[image]);
 async function addCategory(){
  if(categoryRunning.current||busy||disabled||savedId)return;
  const value=normalizeCategoryName(newCategory);if(!value||value.length>80){setError(t("กรุณากรอกชื่อหมวดหมู่ไม่เกิน 80 ตัวอักษร","Enter a category name of up to 80 characters."));return;}
  const existing=categoryNames.find(n=>normalizeCategoryKey(n)===normalizeCategoryKey(value));
  if(existing){setCategory(existing);setAddingCategory(false);setNewCategory("");setError("");return;}
  categoryRunning.current=true;setCategoryBusy(true);setError("");
  try{const r=await fetch("/api/backoffice/catalog",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"create_category",branch_id:branchId,name:value})});
   const j=await r.json();if(!r.ok||j.error||j.data?.persisted!==true)throw Error(j.error?.message??t("ไม่สามารถบันทึกหมวดหมู่ลงระบบได้","Category was not saved to the registry."));
   const next=normalizeCategoryName(j.data.category?.name??value);
   setAddedCategories(old=>mergeCategoryNames([...old,next],th?"th":"en"));setCategory(next);setNewCategory("");setAddingCategory(false);router.refresh();
  }catch(e){setError(e instanceof Error?e.message:t("เพิ่มหมวดหมู่ไม่สำเร็จ","Unable to add category."));}finally{categoryRunning.current=false;setCategoryBusy(false);}
 }
 async function chooseImage(file:File|null){
  if(!file||imageRunning.current||busy||disabled)return;
  imageRunning.current=true;setImageBusy(true);setError("");
  try{setImage(await optimizeProductImage(file));}catch(e){setImage(null);setError(e instanceof Error?e.message:t("ปรับรูปไม่สำเร็จ","Image optimization failed."));}finally{imageRunning.current=false;setImageBusy(false);if(fileInput.current)fileInput.current.value="";}
 }
 async function uploadImage(id:string,optimized:OptimizedImage){
  const r=await fetch("/api/pos/product-media/"+encodeURIComponent(id),{method:"POST",credentials:"include",body:productImageFormData(branchId,optimized)});
  const j=await r.json();if(!r.ok||j.error||!j.data?.asset)throw Error(j.error?.message??t("อัปโหลดรูปไม่สำเร็จ","Image upload failed."));
 }
 const reset=()=>{setAddedCategories([]);setAddingCategory(false);setNewCategory("");setImage(null);setSavedId(null);setName(product?.name??"");setCategory(product?.category??"");setSku(product?.sku??"");setMode(product?"manual":"auto");setStore(String(product?.price??0));setOnline(String(product?.rw_online_price??""));setSpecial(String(product?.special_price??""));setWholesale(String(product?.rw_wholesale_price??""));setRecommended(product?.is_recommended===true);setError("");setOpen(true);};
 async function save(e:React.FormEvent){e.preventDefault();if(running.current||imageRunning.current||categoryRunning.current||addingCategory||!enabled||disabled)return;running.current=true;setBusy(true);setError("");
 let id=savedId;
 try{
  if(!id){
   const input={action:product?"edit":"create",branchId,productId:product?.id??null,expectedUpdatedAt:product?.updated_at??null,skuMode:mode,sku,name,category:selectedCategory,storePrice:store,onlinePrice:online,specialPrice:special,wholesalePrice:wholesale,recommended};
   parseRwCatalogCommand(input,()=>"VALIDATION-ONLY");
   const r=await fetch("/api/backoffice/rw-catalog",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});const j=await r.json();if(!r.ok||j.error||typeof j.data?.id!=="string")throw Error(j.error?.code??"RW_CATALOG_UNAVAILABLE");
   id=j.data.id as string;setSavedId(id);
  }
  if(image)await uploadImage(id,image);
  setOpen(false);router.refresh();
 }catch(e){const raw=e instanceof Error?e.message:"RW_CATALOG_UNAVAILABLE";const messages:Record<string,string>={RW_INVALID_CATALOG:t("กรุณาตรวจสอบชื่อ หมวดหมู่ SKU และราคา (ทศนิยมไม่เกิน 2 ตำแหน่ง)","Check name, category, SKU and prices (max 2 decimals)."),RW_DUPLICATE_SKU:t("รหัส SKU นี้มีอยู่แล้ว กรุณาใช้รหัสอื่น","This SKU already exists."),RW_DUPLICATE_NAME:t("ชื่อสินค้านี้มีอยู่แล้ว","This product name already exists."),RW_CATALOG_CONFLICT:t("ข้อมูลสินค้ามีการเปลี่ยนแปลง กรุณาปิดและโหลดใหม่","Product changed. Close and reload."),RW_MAPPING_REVIEW:t("ต้องตรวจสอบการผูกสต๊อกของสินค้านี้ก่อน","Stock mapping requires review."),RW_CATALOG_UNAVAILABLE:t("ไม่สามารถบันทึกสินค้าได้ กรุณาลองใหม่","Unable to save product. Try again."),RW_CATALOG_NOT_ENABLED:t("ร้านนี้ยังไม่ได้เปิดสิทธิ์บันทึกสินค้า","Product saving is not enabled for this store."),RW_BRANCH_SESSION_REQUIRED:t("กรุณาเข้าสู่สาขาที่ต้องการจัดการสินค้า","Switch to the target branch session."),RW_FORBIDDEN:t("ไม่มีสิทธิ์บันทึกสินค้า","Product saving is not permitted.")};const msg=messages[raw]??raw;setError(id?t("บันทึกสินค้าแล้ว แต่อัปโหลดรูปไม่สำเร็จ สามารถลองอัปโหลดอีกครั้งหรือปิดเพื่อบันทึกเฉพาะสินค้า: ","Product saved; image upload failed. Retry or close to keep the product: ")+msg:msg);}
 finally{setBusy(false);running.current=false;}}
 function close(){if(busy||categoryBusy||imageBusy)return;setOpen(false);if(savedId)router.refresh();}

 return <><button ref={triggerRef} type="button" disabled={disabled} onClick={reset} className={product?"min-h-8 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-900 disabled:opacity-50":"min-h-10 rounded-xl bg-blue-700 px-4 text-sm font-bold text-white disabled:opacity-50"} style={product?undefined:{color:"#fff",backgroundColor:"#1d4ed8"}}>{buttonLabel??(product?t("แก้ไข","Edit"):t("เพิ่มสินค้า","Add product"))}</button>
 {open&&createPortal(<div role="presentation" className="fixed inset-0 z-[180] grid place-items-center bg-slate-900/50 p-2 sm:p-4"><form ref={formRef} role="dialog" aria-modal="true" aria-labelledby={dialogId} onSubmit={save} className="flex max-h-[94dvh] w-full min-w-0 max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl text-slate-900">
 <div className="flex shrink-0 justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5"><div><h3 id={dialogId} className="text-lg font-extrabold sm:text-xl">{product?t("แก้ไขสินค้า · ค้าปลีก–ค้าส่ง","Edit retail & wholesale product"):t("เพิ่มสินค้า · ค้าปลีก–ค้าส่ง","Add retail & wholesale product")}</h3><p className="text-sm text-slate-600">{t("สต๊อกแยกตาม SKU โดยไม่ต้องกำหนดสูตรวัตถุดิบ","Stock per SKU, no ingredient recipe setup")}</p></div><button data-rw-close type="button" disabled={busy||categoryBusy||imageBusy} onClick={close} className="h-10 shrink-0 rounded-lg border px-3 text-sm">{t("ปิด","Close")}</button></div>
 <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-5"><div className="grid gap-4 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 sm:p-4 lg:grid-cols-3">
 <div className="grid content-start gap-1 text-sm font-semibold"><label htmlFor={dialogId+"-category"}>{t("หมวดหมู่","Category")}</label>
 <select id={dialogId+"-category"} data-rw-initial-focus required={!addingCategory} disabled={locked||categoryBusy} className={field} value={addingCategory?"":selectedCategory} onChange={e=>{setCategory(e.target.value);setAddingCategory(false);}}><option value="">{t("เลือกหมวดหมู่","Select category")}</option>{categoryNames.map(n=><option key={n} value={n}>{n}</option>)}</select>
 {!addingCategory?<button type="button" disabled={locked||categoryBusy} onClick={()=>{setAddingCategory(true);setNewCategory("");}} className="justify-self-start text-xs font-bold text-blue-700">+ {t("เพิ่มหมวดหมู่ใหม่","Add new category")}</button>:<div className="grid gap-2"><input aria-label={t("ชื่อหมวดหมู่ใหม่","New category name")} value={newCategory} onChange={e=>setNewCategory(e.target.value)} maxLength={80} disabled={categoryBusy||locked} className={field} placeholder={t("ชื่อหมวดหมู่ใหม่","New category name")}/><div className="flex flex-wrap gap-2"><button type="button" disabled={categoryBusy||locked} onClick={()=>void addCategory()} className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-bold text-white" style={{color:"#fff",backgroundColor:"#1d4ed8"}}>{categoryBusy?"...":t("บันทึกหมวดหมู่","Save category")}</button><button type="button" disabled={categoryBusy} onClick={()=>{setAddingCategory(false);setNewCategory("");}} className="rounded-lg border px-3 py-2 text-xs">{t("ยกเลิก","Cancel")}</button></div></div>}
 </div>
 <label className="grid content-start gap-1 text-sm font-semibold">{t("ชื่อสินค้า","Product name")}<input disabled={locked} required maxLength={120} className={field} value={name} onChange={e=>setName(e.target.value)}/></label>
 <fieldset disabled={locked} className="rounded-lg border border-blue-200 bg-blue-50 p-3"><legend className="px-1 text-sm font-bold text-blue-900">SKU / {t("บาร์โค้ดสินค้า","Barcode")}</legend><div className="flex flex-wrap gap-2 text-xs">{(["auto","manual","both"] as const).map((m,i)=><label key={m} className="flex items-center gap-1"><input type="radio" name="rw-sku-mode" checked={mode===m} disabled={!!product} onChange={()=>setMode(m)}/>{[t("รันอัตโนมัติ","Auto"),t("ใส่เอง","Manual"),t("ทั้ง 2 แบบ","Both")][i]}</label>)}</div>{mode!=="auto"&&<input aria-label="SKU" required={mode==="manual"} readOnly={!!product} maxLength={40} className={field+" mt-2"} value={sku} onChange={e=>setSku(e.target.value)}/>}<p className="mt-2 text-xs text-slate-600">{t("รองรับ Code128 และเลขศูนย์นำหน้า • SKU เดิมคงไว้เพื่อรักษาประวัติ","Code128, leading zeros preserved • existing SKU locked to preserve history")}</p></fieldset>
 <label className="grid gap-1 text-sm font-semibold">{t("จำนวนสต๊อก (ชิ้น)","Stock quantity (pieces)")}<input readOnly value={product?String(product.stock_on_hand_units??"—"):"0"} className={field+" bg-slate-100"}/></label>
 <label className="grid gap-1 text-sm font-semibold">{t("ราคาต้นทุน","Unit cost")}<input readOnly value={product?.rw_cost==null?"—":String(product.rw_cost)} className={field+" bg-slate-100"}/></label>
 <label className="grid gap-1 text-sm font-semibold">{t("ราคาขายหน้าร้าน","Store price")}<input disabled={locked} required inputMode="decimal" className={field} value={store} onChange={e=>setStore(e.target.value)}/></label>
 <label className="grid gap-1 text-sm font-semibold">{t("ราคาขายออนไลน์","Online price")}<input disabled={locked} inputMode="decimal" className={field} value={online} onChange={e=>setOnline(e.target.value)} placeholder="—"/></label>
 <label className="grid gap-1 text-sm font-semibold text-amber-800">{t("ราคาพิเศษ","Special price")}<input disabled={locked} inputMode="decimal" className={field} value={special} onChange={e=>setSpecial(e.target.value)} placeholder="—"/></label>
 <label className="grid gap-1 text-sm font-semibold">{t("ราคาขายส่ง","Wholesale price")}<input disabled={locked} inputMode="decimal" className={field} value={wholesale} onChange={e=>setWholesale(e.target.value)} placeholder="—"/></label>
 <label className="flex items-center gap-2 text-sm"><input disabled={locked} type="checkbox" checked={recommended} onChange={e=>setRecommended(e.target.checked)}/>{t("สินค้าแนะนำ","Recommended")}</label>
 <div className="grid gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:col-span-2 lg:col-span-3"><div className="text-sm font-semibold">{t("รูปสินค้า","Product image")}</div><div className="flex flex-wrap items-center gap-3">
 <div className="grid h-24 w-24 shrink-0 place-items-center overflow-hidden rounded-lg border bg-slate-50">{(preview||product?.rw_thumbnail)?<img src={preview||product?.rw_thumbnail||""} alt={t("ตัวอย่างรูปสินค้า","Product image preview")} className="h-full w-full object-contain"/>:<span className="text-xs text-slate-500">{t("ยังไม่มีรูป","No image")}</span>}</div>
 <div className="min-w-0 flex-1 space-y-2"><input ref={fileInput} aria-label={t("เลือกรูปสินค้า","Choose product image")} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy||imageBusy||disabled} onChange={e=>void chooseImage(e.target.files?.[0]??null)} className="block w-full text-xs text-slate-700"/>
 {imageBusy?<p role="status" className="text-xs">{t("กำลังปรับขนาดรูป","Optimizing image")}</p>:image?<p className="text-xs text-slate-600">{image.displayWidth} × {image.displayHeight} px · {Math.ceil((image.display.size+image.thumbnail.size)/1024)} KB {t("รวมรูปย่อ","including thumbnail")}</p>:<p className="text-xs text-slate-600">{t("JPG / PNG / WebP ไม่เกิน 20 MB · ระบบปรับขนาดและบีบอัดอัตโนมัติ","JPG / PNG / WebP up to 20 MB · Automatically resized and compressed")}</p>}
 {image&&<button type="button" disabled={busy||imageBusy} onClick={()=>setImage(null)} className="text-xs font-semibold text-red-700">{t("นำรูปที่เลือกออก","Clear selected image")}</button>}</div></div></div>
 </div><p className="mt-3 text-xs text-slate-600">{t("สต๊อกและต้นทุนเปลี่ยนจากการรับเข้า/ปรับยอดที่ตรวจสอบได้เท่านั้น ไม่แก้ยอดผ่านฟอร์มสินค้า · ราคาออนไลน์และขายส่งยังไม่เชื่อมระบบคิดเงิน","Stock and cost change only through verified receipts/adjustments, not catalogue edits. Online and wholesale prices are not yet connected to checkout.")}</p>
 </div><div className="shrink-0 border-t border-slate-200 bg-white px-3 py-3 sm:px-5">{error&&<p role="alert" className="mb-2 rounded bg-red-50 p-2 text-sm text-red-800">{error}</p>}
 <div className="flex justify-end gap-2"><button type="button" disabled={busy||categoryBusy||imageBusy} onClick={close} className="rounded-lg border px-4 py-2 text-sm">{t("ยกเลิก","Cancel")}</button><button type="submit" disabled={busy||categoryBusy||imageBusy||addingCategory||!enabled||disabled} title={!enabled?t("ยังไม่ได้เปิดสิทธิ์บันทึกสินค้า","Product saving is not enabled"):undefined} className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy?t("กำลังบันทึก","Saving"):savedId?t("บันทึกรูปอีกครั้ง","Retry image upload"):t("บันทึกสินค้า","Save product")}</button></div></div></form></div>,document.body)}</>;
}
