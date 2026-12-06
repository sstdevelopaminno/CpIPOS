"use client";
import {useEffect,useRef,useState} from "react";
import {RwMobileBarcodeCamera} from "@/components/pos-preview/rw-mobile-barcode-camera";
import {fetchCatalogJson} from "@/lib/retail-wholesale/catalog-batch-client";
import {isInventoryBranch} from "@/lib/retail-wholesale/inventory-session-policy";
type Product={productId:string;sku:string;name:string;quantity:number|null;canAdjust:boolean};
type Pending={branchId:string;productId:string;requestId:string;delta:number};
const field="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 disabled:opacity-50";
const button="min-h-12 w-full rounded-xl bg-blue-700 px-4 font-bold text-white disabled:opacity-50";
const endpoint="/api/backoffice/rw-inventory/count";
function validPending(x:unknown,branchId:string):x is Pending{
 if(!x||typeof x!=="object")return false;
 const p=x as Pending;
 return p.branchId===branchId&&isInventoryBranch(p.productId)&&isInventoryBranch(p.requestId)&&Number.isSafeInteger(p.delta)&&p.delta!==0&&Math.abs(p.delta)<=999999999;
}
export function RwInventoryMobileCount({branchId,th}:{branchId:string;th:boolean}){
 const t=(a:string,b:string)=>th?a:b;
 const storageKey="rw-inventory-pending-v1:"+branchId;
 const [ready,setReady]=useState(false),[session,setSession]=useState(false),[busy,setBusy]=useState(false),[employee,setEmployee]=useState(""),[pin,setPin]=useState(""),[sku,setSku]=useState(""),[product,setProduct]=useState<Product|null>(null),[direction,setDirection]=useState<1|-1>(1),[qty,setQty]=useState(""),[pending,setPending]=useState<Pending|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const running=useRef(false),input=useRef<HTMLInputElement>(null);
 function describeError(code:string){
  const messages:Record<string,string>={RW_INSUFFICIENT_STOCK:t("สินค้าไม่พอสำหรับตัดสต๊อก","Insufficient stock"),RW_STOCK_VALUATION_REVIEW:t("ยังไม่มีต้นทุนที่ยืนยันได้ ให้เจ้าของร้านตรวจสอบ","Verified cost required; ask the owner"),RW_STOCK_MAPPING_REVIEW:t("ต้องตรวจสอบการเชื่อมโยงสต๊อกสินค้า","Stock mapping requires review"),RW_STOCK_REQUEST_CONFLICT:t("เลขคำขอซ้ำกับข้อมูลอื่น ห้ามส่งรายการใหม่ก่อนตรวจสอบ","Request conflict; verify the original transaction first"),RW_INVENTORY_LOGIN_REQUIRED:t("หมดเวลาเข้าสู่ระบบ กรุณาเข้าสู่ระบบอีกครั้ง","Session expired. Sign in again."),RW_INVENTORY_LOGIN_DENIED:t("รหัสพนักงาน/PIN ไม่ถูกต้อง หรือไม่มีสิทธิ์สาขานี้","Incorrect credentials or unavailable branch")};
  return messages[code]??t("ไม่สามารถยืนยันผลได้ กรุณาลองใหม่","Unable to confirm. Please retry.");
 }
 useEffect(()=>{
  let cancelled=false;const controller=new AbortController();
  try{const raw=sessionStorage.getItem(storageKey);if(raw){const x=JSON.parse(raw);if(validPending(x,branchId))setPending(x);}}catch{/* storage unavailable; no write until recovery state can persist */}
  void fetchCatalogJson(endpoint+"?"+new URLSearchParams({branchId}),{signal:controller.signal}).then(({res,body})=>{if(!cancelled)setSession(res.ok&&body?.data?.branchId===branchId);}).catch(()=>{}).finally(()=>{if(!cancelled)setReady(true);});
  return()=>{cancelled=true;controller.abort();};
 },[branchId,storageKey]);
 async function login(){
  if(running.current||!/^\d{1,32}$/.test(employee)||!/^\d{4,12}$/.test(pin))return;
  running.current=true;setBusy(true);setError("");setNotice("");
  const credential=pin;setPin("");
  try{
   const {res,body}=await fetchCatalogJson("/api/backoffice/rw-inventory/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({branchId,employeeCode:employee,pin:credential})});
   if(!res.ok||body?.data?.branchId!==branchId){setError(describeError(body?.error?.code??""));return;}
   setSession(true);setEmployee("");
  }catch{setError(describeError(""));}finally{running.current=false;setBusy(false);}
 }
 async function lookup(raw:string){
  const code=raw.trim();if(running.current||pending||!session||!code||code.length>128)return;
  running.current=true;setBusy(true);setError("");setNotice("");setProduct(null);setSku(code);setQty("");
  try{
   const {res,body}=await fetchCatalogJson(endpoint+"?"+new URLSearchParams({branchId,sku:code}));
   if(!res.ok){if(res.status===401)setSession(false);setError(describeError(body?.error?.code??""));return;}
   const p=body?.data;
   if(p?.found===false){setError(t("ไม่พบสินค้ารหัสนี้ในสาขา","Product not found in this branch"));return;}
   if(p?.found!==true||!isInventoryBranch(p.productId)||p.sku!==code||typeof p.name!=="string"||typeof p.canAdjust!=="boolean"||(p.quantity!==null&&(!Number.isSafeInteger(p.quantity)||p.quantity<0)))throw Error();
   setProduct(p);
  }catch{setError(describeError(""));}finally{running.current=false;setBusy(false);}
 }
 async function save(){
  if(running.current||!session)return;
  let command=pending;
  if(!command){
   const n=Number(qty);if(!product?.canAdjust||!/^\d{1,9}$/.test(qty)||!Number.isSafeInteger(n)||n<=0)return;
   command={branchId,productId:product.productId,requestId:crypto.randomUUID(),delta:direction*n};
   // Persist before sending: never lose exact request identity on reload.
   try{sessionStorage.setItem(storageKey,JSON.stringify(command));}catch{setError(t("ไม่สามารถเก็บข้อมูลกู้คืนคำขอได้ กรุณาเปิดการจัดเก็บข้อมูลของเบราว์เซอร์","Browser session storage is required for safe retry."));return;}
   setPending(command);
  }
  running.current=true;setBusy(true);setError("");setNotice("");
  try{
   const {res,body}=await fetchCatalogJson(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(command)});
   const data=body?.data;
   if(!res.ok){
    if(res.status===401)setSession(false);
    // Definitive transaction rejection on the first attempt can be corrected.
    // Once recovering an uncertain write, never discard its identity automatically.
    if(!pending&&res.status===409&&body?.error?.code!=="RW_STOCK_REQUEST_CONFLICT"){sessionStorage.removeItem(storageKey);setPending(null);}
    setError(describeError(body?.error?.code??""));return;
   }
   if(!data||data.productId!==command.productId||typeof data.movementId!=="string"||!Number.isSafeInteger(data.quantityAfter)||data.quantityAfter<0)throw Error();
   sessionStorage.removeItem(storageKey);setPending(null);
   setNotice(t("บันทึกแล้ว · ยอดหลังทำรายการ ","Saved · quantity after movement ")+data.quantityAfter);
   setProduct(null);setSku("");setQty("");input.current?.focus();
  }catch{setError(t("ยังยืนยันผลไม่ได้ ให้ลองบันทึกคำขอเดิมเท่านั้น","Outcome uncertain. Retry only the same request."));}finally{running.current=false;setBusy(false);}
 }
 return <main className="h-full overflow-y-auto bg-slate-100 p-3 sm:p-6"><section className="mx-auto max-w-xl space-y-4 rounded-2xl bg-white p-4 shadow-sm sm:p-6">
  <header><p className="text-sm font-bold text-blue-700">CpiPOS · INVENTORY</p><h1 className="text-2xl font-bold">{t("ตรวจนับสต๊อกสินค้า","Stock count")}</h1><p className="text-xs text-slate-500 break-all">{t("รหัสสาขา","Branch ID")}: {branchId}</p></header>
  {!ready?<p role="status">{t("กำลังตรวจสอบสิทธิ์...","Checking access...")}</p>:!session?<form className="space-y-3" onSubmit={e=>{e.preventDefault();void login();}}>
   <label className="grid gap-1 text-sm font-bold">{t("รหัสพนักงาน","Employee code")}<input className={field} inputMode="numeric" autoComplete="username" maxLength={32} value={employee} onChange={e=>setEmployee(e.target.value.replace(/\D/g,""))} disabled={busy}/></label>
   <label className="grid gap-1 text-sm font-bold">PIN<input className={field} type="password" inputMode="numeric" autoComplete="current-password" maxLength={12} value={pin} onChange={e=>setPin(e.target.value.replace(/\D/g,""))} disabled={busy}/></label>
   <button className={button} disabled={busy||!employee||pin.length<4}>{busy?t("กำลังตรวจสอบ...","Checking..."):t("เข้าสู่ระบบคลังสินค้า","Sign in to inventory")}</button>
  </form>:<>
   {pending?<div role="status" className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-3"><strong>{t("มีคำขอที่ต้องยืนยันผล","Pending request requires confirmation")}</strong><p className="text-sm break-all">{pending.requestId}</p><p>{pending.delta>0?"+":""}{pending.delta} {t("ชิ้น","units")}</p><button type="button" className={button} disabled={busy} onClick={()=>void save()}>{t("ลองบันทึกคำขอเดิม","Retry same request")}</button></div>:<>
    <form className="flex gap-2" onSubmit={e=>{e.preventDefault();void lookup(sku);}}><input ref={input} className={field+" min-w-0"} value={sku} onChange={e=>{setSku(e.target.value);setProduct(null);}} placeholder={t("สแกนหรือกรอกบาร์โค้ด / SKU","Scan or enter barcode / SKU")} maxLength={128} disabled={busy} autoComplete="off"/><button type="submit" className="rounded-xl bg-blue-700 px-4 font-bold text-white" disabled={busy||!sku}>{t("ค้นหา","Find")}</button></form>
    <RwMobileBarcodeCamera th={th} disabled={busy} onScan={v=>void lookup(v)}/>
    {product&&<div className="space-y-3 rounded-xl border border-slate-200 p-3"><h2 className="text-lg font-bold break-words">{product.name}</h2><p className="font-mono text-xs">{product.sku}</p><p>{t("คงเหลือ","Available")}: <strong className="text-2xl">{product.quantity??"—"}</strong></p>
     {!product.canAdjust?<p className="text-sm text-amber-800">{t("ไม่สามารถปรับสต๊อกได้ ต้องตรวจสอบข้อมูลและต้นทุนก่อน","Stock mapping or cost must be verified first")}</p>:<><div className="grid grid-cols-2 gap-2">{([1,-1] as const).map(d=><label key={d} className={"flex min-h-12 items-center justify-center gap-2 rounded-xl border font-bold "+(direction===d?(d===1?"border-emerald-600 bg-emerald-50 text-emerald-800":"border-red-600 bg-red-50 text-red-800"):"border-slate-300")}><input type="radio" name="direction" checked={direction===d} onChange={()=>setDirection(d)} disabled={busy}/>{d===1?t("เพิ่มสต๊อก","Add stock"):t("ตัดสต๊อก","Remove stock")}</label>)}</div>
      <label className="grid gap-1 text-sm font-bold">{t("จำนวนชิ้น","Quantity")}<input className={field} value={qty} onChange={e=>setQty(e.target.value.replace(/\D/g,"").slice(0,9))} inputMode="numeric" disabled={busy}/></label>
      <button type="button" className={button} onClick={()=>void save()} disabled={busy||!qty||Number(qty)<=0}>{t("บันทึก","Save")}</button></>}
    </div>}
   </>}
  </>}
  {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
  {notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
 </section></main>;
}
