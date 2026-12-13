"use client";
import {useEffect,useId,useMemo,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {useRouter} from "next/navigation";
import {parseRwSessionStockAdjustment,type RwBranchStockKind} from "@/lib/retail-wholesale/branch-stock-adjustment";
import {rwStockSearch} from "@/lib/retail-wholesale/stock-toolbar";
import {RwMobileBarcodeCamera} from "@/components/pos-preview/rw-mobile-barcode-camera";
import {decodeMobileStockRecovery,mobileStockRecoveryKey,type MobileStockRecovery,type MobileStockCommand} from "@/lib/retail-wholesale/mobile-stock-recovery";
import {fetchCatalogJson} from "@/lib/retail-wholesale/catalog-batch-client";
export type RwStockChoice={id:string;name:string;sku:string|null;is_active:boolean;stock_on_hand_units?:number|null;rw_cost?:number|null};
type Props={th:boolean;branchId:string;products:RwStockChoice[];enabled:boolean;mobile?:boolean;mobileScope?:{tenantId:string;actorId:string}};
const field="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100";
export function RwBranchStockAdjustment({th,branchId,products,enabled,mobile=false,mobileScope}:Props){
 const t=(a:string,b:string)=>th?a:b;
 const router=useRouter(),id=useId(),dialog=useRef<HTMLDialogElement>(null),running=useRef(false);
 const request=useRef<{id:string;fingerprint:string}|null>(null);
 const [query,setQuery]=useState(""),[selected,setSelected]=useState<RwStockChoice|null>(null);
 const searchRef=useRef<HTMLInputElement>(null),quantityRef=useRef<HTMLInputElement>(null);
 const matches=useMemo(()=>rwStockSearch(products,query),[products,query]);
 const productId=selected?.id??"",name=selected?.name??"",stock=selected?.stock_on_hand_units??null,unitCost=selected?.rw_cost??null;
 const openingAllowed=stock===0&&unitCost===null,correctionAllowed=stock!==null&&unitCost!==null&&unitCost>0;
 const canAdjust=enabled&&!!selected&&(openingAllowed||correctionAllowed);
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [kind,setKind]=useState<RwBranchStockKind>("count_adjustment"),[direction,setDirection]=useState<"add"|"subtract">("add");
 const [quantity,setQuantity]=useState(""),[cost,setCost]=useState("");
 const recoveryKey=mobile&&mobileScope?mobileStockRecoveryKey(mobileScope.tenantId,branchId):null;
 const actorId=mobileScope?.actorId;
 const [recoveryReady,setRecoveryReady]=useState(!mobile),[recoveryBlocked,setRecoveryBlocked]=useState(false),[pending,setPending]=useState<MobileStockRecovery|null>(null);
 const [confirmed,setConfirmed]=useState(false);
 useEffect(()=>{
  if(!mobile)return;
  try{
   if(!recoveryKey||!actorId)throw Error("MISSING_SCOPE");
   const raw=sessionStorage.getItem(recoveryKey);
   const recovered=raw?decodeMobileStockRecovery(raw,branchId):null;
   if(recovered&&recovered.actorId!==actorId)throw Error("ACTOR_MISMATCH");
   setPending(recovered);setUncertain(Boolean(recovered));setRecoveryBlocked(false);setRecoveryReady(true);
  }catch{setRecoveryBlocked(true);setRecoveryReady(true);}
 },[mobile,recoveryKey,actorId,branchId]);
 useEffect(()=>{if(mobile&&enabled&&recoveryReady&&!recoveryBlocked)setOpen(true);},[mobile,enabled,recoveryReady,recoveryBlocked]);
 useEffect(()=>{if(!open)return;const el=dialog.current;if(el&&!el.open){el.showModal();searchRef.current?.focus();}return()=>{if(el?.open)el.close();};},[open]);
 function begin(){
  if(!enabled||!recoveryReady||recoveryBlocked)return;
  setConfirmed(false);
  if(!uncertain){setSelected(null);setQuery("");setKind("count_adjustment");setDirection("add");setQuantity("");setCost("");setError("");setNotice("");request.current=null;}
  setOpen(true);
 }
 function close(){if(running.current||(mobile&&uncertain))return;setOpen(false);}
 function choose(item:RwStockChoice){
  if(running.current||uncertain||!enabled||!recoveryReady||recoveryBlocked)return;
  setSelected(item);setQuery(item.sku??item.name);setKind(item.stock_on_hand_units===0&&item.rw_cost==null?"opening_balance":"count_adjustment");setDirection("add");setQuantity("");setCost("");setError("");request.current=null;
 }
 useEffect(()=>{if(!open||selected||busy||uncertain||!matches.exact)return;const item=matches.exact;const timer=setTimeout(()=>choose(item),180);return()=>clearTimeout(timer);},[open,selected,busy,uncertain,matches.exact,enabled]); // eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{if(open&&selected&&!uncertain)quantityRef.current?.focus();},[open,selected,uncertain]);
 const delta=Number(quantity)*(kind==="count_adjustment"&&direction==="subtract"?-1:1);
 const nextQty=(stock??0)+delta;
 const locked=busy||uncertain;
 async function save(event:React.FormEvent){
  event.preventDefault();
  if(running.current||!enabled||!recoveryReady||recoveryBlocked)return;
  if(mobile&&pending){await submit(pending.command);return;}
  if(!productId||!canAdjust||(!uncertain&&((kind==="opening_balance"&&!openingAllowed)||(kind==="count_adjustment"&&!correctionAllowed))))return;
  if(!/^\d+$/.test(quantity)||!Number.isSafeInteger(delta)||delta===0||(!uncertain&&nextQty<0)){setError(t("ตรวจสอบจำนวนสินค้าให้ถูกต้อง","Check stock quantity."));return;}
  const command={branchId,productId,kind,delta,openingUnitCost:kind==="opening_balance"?cost:null};
  const fingerprint=JSON.stringify(command);
  if(uncertain&&request.current?.fingerprint!==fingerprint){setError(t("ต้องตรวจสอบรายการเดิมก่อนส่งใหม่","Reconcile the previous request before submitting again."));return;}
  if(request.current?.fingerprint!==fingerprint)request.current={id:crypto.randomUUID(),fingerprint};
  const currentRequest=request.current;
  if(!currentRequest)return;
  const payload:MobileStockCommand={...command,requestId:currentRequest.id};
  try{parseRwSessionStockAdjustment(payload);}catch{setError(t("กรุณาตรวจสอบจำนวนและต้นทุน","Check quantity and cost."));return;}
  if(mobile){
   if(!recoveryKey||!actorId)return;
   const envelope={actorId,command:payload};
   try{sessionStorage.setItem(recoveryKey,JSON.stringify(envelope));}catch{setError(t("ไม่สามารถเก็บคำขอกู้คืน กรุณาเปิดการจัดเก็บข้อมูลของเบราว์เซอร์","Browser storage is required for safe recovery."));return;}
   setPending(envelope);
  }
  await submit(payload,true);
 }
 async function submit(payload:MobileStockCommand,fresh=false){
  if(running.current)return;
  running.current=true;setBusy(true);setError("");
  try{
   const {res:response,body}=await fetchCatalogJson("/api/backoffice/rw-live-branch-stock/session",{method:"POST",headers:{"Content-Type":"application/json",...(mobile&&mobileScope?{"x-rw-expected-actor":mobileScope.actorId,"x-rw-expected-tenant":mobileScope.tenantId}:{})},body:JSON.stringify(payload)});
   if(response.ok&&!body?.error&&typeof body?.data?.movement_id==="string"&&typeof body?.data?.quantity_after==="number"){
    setNotice(t("บันทึกสต๊อกสำเร็จ คงเหลือ ","Stock recorded. Balance: ")+body.data.quantity_after);
    if(mobile&&recoveryKey){
     try{sessionStorage.removeItem(recoveryKey);}catch{setUncertain(true);setError(t("บันทึกแล้ว แต่ยังล้างคำขอกู้คืนไม่ได้ กรุณายืนยันคำขอเดิม","Saved, but recovery storage could not be cleared. Confirm the same request."));return;}
     setPending(null);setConfirmed(true);
    }
    request.current=null;setUncertain(false);setOpen(false);router.refresh();return;
   }
   const code=body?.error?.code;
   const messages:Record<string,string>={
    RW_BRANCH_STOCK_NOT_ENABLED:t("ยังไม่สามารถปรับสต๊อกได้ในขณะนี้","Stock adjustment is currently unavailable."),
    RW_INSUFFICIENT_STOCK:t("จำนวนคงเหลือไม่เพียงพอ","Insufficient stock."),
    RW_OPENING_BALANCE_NOT_ALLOWED:t("สินค้านี้ไม่เข้าเงื่อนไขยอดยกมา กรุณาตรวจสอบประวัติสต๊อก","Opening balance is not permitted. Review history."),
    RW_STOCK_MAPPING_REVIEW:t("ต้องตรวจสอบการผูก SKU กับสต๊อกก่อน","Stock mapping requires review."),
    RW_STOCK_VALUATION_REVIEW:t("ต้องตรวจสอบต้นทุนและมูลค่าสต๊อกก่อน","Stock valuation requires review."),
    RW_STOCK_REQUEST_CONFLICT:t("คำขอซ้ำมีข้อมูลไม่ตรงกัน กรุณาตรวจสอบประวัติ","Request conflict. Review stock history."),
    RW_STOCK_PRODUCT_NOT_FOUND:t("ไม่พบสินค้าที่ใช้งานในสาขานี้","Active product not found."),
    RW_RECOVERY_SCOPE_MISMATCH:t("กรุณาใช้บัญชีเดิมเพื่อยืนยันคำขอ","Sign in as the original account to confirm the request."),
    RW_FORBIDDEN:t("ไม่มีสิทธิ์ปรับสต๊อก","Access denied."),
    RW_BRANCH_SESSION_REQUIRED:t("กรุณาเข้าสู่ POS ของสาขานี้","Sign in to this branch."),
    RW_INVALID_STOCK_ADJUSTMENT:t("ข้อมูลปรับสต๊อกไม่ถูกต้อง","Invalid adjustment.")
   };
   if(typeof code==="string"&&Object.hasOwn(messages,code)){
    setError(messages[code]);
    // A definitive rejection on the initial attempt may be edited. Never discard
    // a previously uncertain request based on a later permission or stock error.
    if(mobile&&fresh&&recoveryKey&&code!=="RW_STOCK_REQUEST_CONFLICT"){
     try{sessionStorage.removeItem(recoveryKey);setPending(null);request.current=null;setUncertain(false);}
     catch{setUncertain(true);}
    }else if(mobile||code==="RW_STOCK_REQUEST_CONFLICT")setUncertain(true);
   }else{setUncertain(true);setError(t("ยังยืนยันผลบันทึกไม่ได้ ให้ตรวจสอบประวัติหรือส่งคำขอเดิมซ้ำ ห้ามสร้างรายการใหม่","Outcome uncertain. Review history or retry the identical request; do not create a new adjustment."));}
  }catch{setUncertain(true);setError(t("การเชื่อมต่อขัดข้อง ห้ามสร้างรายการใหม่ ให้ตรวจสอบประวัติหรือส่งคำขอเดิมซ้ำ","Connection lost. Review history or retry the identical request, not a new adjustment."));}
  finally{running.current=false;setBusy(false);}
 }
 return <div className="grid gap-3">
  {mobile&&recoveryBlocked&&<p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">{t("ไม่สามารถตรวจสอบคำขอค้างในแท็บนี้ได้ กรุณาใช้บัญชีเดิมและติดต่อผู้ดูแลเพื่อตรวจสอบประวัติ ห้ามสร้างรายการซ้ำ","Pending recovery cannot be verified in this tab. Use the original account and reconcile history; do not create a duplicate.")}</p>}
  <button type="button" disabled={!enabled||!recoveryReady||recoveryBlocked} onClick={begin} title={!enabled?t("ยังไม่สามารถปรับสต๊อกได้ในขณะนี้","Stock adjustment is currently unavailable."):undefined} className={mobile?"min-h-12 w-full rounded-lg border border-blue-200 bg-blue-50 px-3 text-base font-bold text-blue-800 disabled:opacity-50":"min-h-8 whitespace-nowrap rounded-lg border border-blue-200 bg-blue-50 px-2 text-xs font-bold text-blue-800 disabled:opacity-50"}>{mobile?(confirmed?t("สแกนสินค้าถัดไป","Scan next product"):t("เปิดหน้าตรวจนับ","Open stock count")):t("เพิ่ม/ตัดสต๊อก","Adjust stock")}</button>
  {notice&&<span role="status" className={mobile?"rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-800":"text-[10px] text-emerald-700"}>{notice}</span>}
  {open&&createPortal(<dialog ref={dialog} aria-labelledby={id} onCancel={e=>{e.preventDefault();close();}} className="m-auto w-[calc(100%-1rem)] max-w-lg rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/50"><form onSubmit={save} className="flex max-h-[92dvh] min-h-0 flex-col">
   <header className="shrink-0 border-b p-4"><h3 id={id} className="text-lg font-extrabold">{t("ปรับสต๊อกสินค้า","Branch stock adjustment")}</h3>{selected&&<><p className="text-sm">{name} · {selected.sku}</p><p className="mt-1 text-xs text-slate-600">{t("คงเหลือ","Current balance")}: {stock??"—"} · {t("ต้นทุนเฉลี่ย","Average cost")}: {unitCost??"—"}</p></>}</header>
   <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
    {mobile&&pending&&uncertain?<div role="status" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3"><p className="font-bold">{t("มีรายการที่ต้องยืนยันผล","Pending stock request")}</p><p className="break-all text-xs">{pending.command.requestId}</p><p>{pending.command.delta>0?"+":""}{pending.command.delta} {t("ชิ้น","pieces")}</p><p className="text-xs">{t("ส่งเฉพาะคำขอเดิม ห้ามปิดแท็บหรือสร้างรายการใหม่จนกว่าจะยืนยันผล","Retry only this request. Keep the tab open until the outcome is confirmed.")}</p></div>:<>
    <label className="grid gap-1 text-sm font-semibold">{t("สแกนบาร์โค้ด / ค้นหาชื่อสินค้า","Scan barcode / search product")}<input ref={searchRef} type="search" name="rw-stock-search" autoComplete="off" value={query} disabled={locked} onChange={e=>{setQuery(e.target.value);setSelected(null);setError("");}} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();const item=matches.exact??(!/^\d+$/.test(query.normalize("NFKC").trim())&&matches.items.length===1?matches.items[0]:null);if(item)choose(item);}}} placeholder={t("ยิงบาร์โค้ดหรือพิมพ์ชื่อสินค้า","Scan or type product name")} className={field}/></label>
    {mobile&&!selected&&<RwMobileBarcodeCamera th={th} disabled={locked} onScan={value=>{if(locked)return;const found=rwStockSearch(products,value);setQuery(value);if(found.exact)choose(found.exact);else {setSelected(null);setError(t("ไม่พบรหัสสินค้าที่ตรงกันในสาขานี้","No exact matching barcode in this branch."));}}}/>}
    {!selected&&<div className="max-h-44 space-y-1 overflow-y-auto">{query.trim()&&!matches.items.length?<p role="status" className="text-sm text-slate-500">{t("ไม่พบสินค้า","No products found")}</p>:matches.items.map(item=><button type="button" key={item.id} onClick={()=>choose(item)} disabled={locked} className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200 p-2 text-left text-sm hover:bg-blue-50"><span><strong>{item.name}</strong><small className="block text-slate-500">{item.sku}</small></span><span>{t("คงเหลือ","Stock")}: {item.stock_on_hand_units??"—"}</span></button>)}</div>}
    {selected&&!canAdjust&&!uncertain&&<p role="status" className="text-sm text-slate-600">{t("กรุณาตรวจสอบข้อมูลสต๊อกและต้นทุนของสินค้านี้","Verify product stock and cost.")}</p>}
    {selected&&(canAdjust||uncertain)&&<>
    <p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-700">{t("บันทึกการตรวจนับด้วยบัญชีที่เข้าสู่ระบบ ไม่ใช่ใบรับซื้อสินค้า","Count recorded under your signed-in account; not a purchase receipt.")}</p>
    <label className="grid gap-1 text-sm font-semibold">{t("ประเภท","Type")}<select value={kind} disabled={locked} onChange={e=>setKind(e.target.value as RwBranchStockKind)} className={field}>{openingAllowed&&<option value="opening_balance">{t("ยอดสต๊อกยกมา","Opening balance")}</option>}{correctionAllowed&&<option value="count_adjustment">{t("ปรับยอดจากการตรวจนับ","Count correction")}</option>}</select></label>
    {kind==="count_adjustment"&&<div className="grid grid-cols-2 gap-2"><button type="button" disabled={locked} aria-pressed={direction==="add"} onClick={()=>setDirection("add")} className="min-h-11 rounded-lg border border-emerald-300 px-2 font-semibold text-emerald-800 aria-pressed:bg-emerald-100">+ {t("เพิ่มสต๊อก","Add")}</button><button type="button" disabled={locked} aria-pressed={direction==="subtract"} onClick={()=>setDirection("subtract")} className="min-h-11 rounded-lg border border-red-300 px-2 font-semibold text-red-800 aria-pressed:bg-red-100">− {t("ตัดสต๊อก","Subtract")}</button></div>}
    <label className="grid gap-1 text-sm font-semibold">{t("จำนวน (ชิ้น)","Quantity (pieces)")}<span className="flex items-center gap-2"><button type="button" aria-label={t("ลดจำนวน","Decrease quantity")} disabled={locked||Number(quantity||0)<=1} onClick={()=>setQuantity(String(Math.max(1,Number(quantity||1)-1)))} className="min-h-11 min-w-11 rounded-lg border text-lg font-bold">−</button><input ref={quantityRef} value={quantity} onChange={e=>{if(/^\d{0,9}$/.test(e.target.value))setQuantity(e.target.value);}} inputMode="numeric" maxLength={9} disabled={locked} className={field+" text-center"}/><button type="button" aria-label={t("เพิ่มจำนวน","Increase quantity")} disabled={locked||Number(quantity||0)>=999999999} onClick={()=>setQuantity(String(Math.min(999999999,Number(quantity||0)+1)))} className="min-h-11 min-w-11 rounded-lg border text-lg font-bold">+</button></span></label>
    {kind==="opening_balance"&&<label className="grid gap-1 text-sm font-semibold">{t("ต้นทุนยกมาต่อชิ้น (บาท)","Opening unit cost (THB)")}<input value={cost} onChange={e=>setCost(e.target.value)} inputMode="decimal" disabled={locked} className={field}/></label>}
    {!uncertain&&quantity&&Number.isSafeInteger(delta)&&<p className="text-sm font-semibold">{t("ยอดหลังปรับโดยประมาณ","Estimated balance after adjustment")}: {nextQty}</p>}
    </>}
    </>}
    {error&&<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2 text-sm text-red-800">{error}</p>}
   </div>
   <footer className="flex shrink-0 justify-end gap-2 border-t p-3"><button type="button" disabled={busy||(mobile&&uncertain)} onClick={close} className="min-h-11 rounded-lg border px-3 text-sm">{t("ปิด","Close")}</button><button type="submit" disabled={busy||(!canAdjust&&!(mobile&&pending&&uncertain))||recoveryBlocked} className="min-h-11 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white disabled:opacity-50">{busy?t("กำลังบันทึก","Saving"):uncertain?t("ส่งคำขอเดิมซ้ำ","Retry same request"):t("ยืนยันปรับสต๊อก","Confirm adjustment")}</button></footer>
  </form></dialog>,document.body)}
 </div>;
}
