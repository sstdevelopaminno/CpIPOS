"use client";
import {useRef,useState} from "react";
import {buildRwMasterSave,findRwProductSku,initialRwPricingDraft,MAX_RW_DRAFT_TIERS,quoteRwPricingDraft,type RwMasterRule,type RwPricingDraft} from "@/lib/retail-wholesale/product-master-pricing";
import type {Unit,RwPriceMode} from "@/lib/retail-wholesale/sales-preview";
const field="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const action="min-h-10 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50";
const money=(n:number)=>new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB"}).format(n/100);
const messages:Record<string,string>={RW_INVALID_SKU:"รหัส SKU ไม่ถูกต้อง",RW_SKU_NOT_FOUND:"ไม่พบ SKU ในสาขานี้",RW_AMBIGUOUS_SKU:"พบ SKU ซ้ำ กรุณาตรวจสอบข้อมูล",RW_INVALID_CONVERSION:"กรอกจำนวนเต็ม 1–999,999,999 เท่านั้น",RW_INVALID_WHOLESALE:"ราคาส่งต้องมากกว่า 0 และไม่เกินราคาปลีก (ทศนิยมไม่เกิน 2 ตำแหน่ง)",RW_DUPLICATE_TIER:"จำนวนขั้นต่ำซ้ำกัน",RW_TIER_PRICE_INCREASE:"ราคาต่อชิ้นต้องไม่เพิ่มขึ้นเมื่อซื้อจำนวนมากขึ้น",RW_MULTI_TIER_DRAFT_ONLY:"หลายระดับเป็นแบบร่างเท่านั้น ยังบันทึกไม่ได้",rw_unknown_unit:"ยังไม่ได้กำหนดหน่วยนี้",rw_total_overflow:"ยอดเกินขอบเขตที่ระบบรองรับ",RW_PRICE_CONFLICT:"ข้อมูลเปลี่ยนแปลงแล้ว กรุณาโหลดใหม่",RW_PRICE_SAVE_FAILED:"ไม่สามารถยืนยันผลบันทึกได้"};
function explain(e:unknown){const code=e instanceof Error?e.message:"";return Object.hasOwn(messages,code)?messages[code]:"ไม่สามารถดำเนินการได้ กรุณาตรวจสอบและโหลดข้อมูลใหม่";}
export function RwProductPricingWorkspace({rules,canConfigure,blocked,invalidated,onInvalidate}:{rules:RwMasterRule[];canConfigure:boolean;blocked:boolean;invalidated:boolean;onInvalidate:()=>void}){
 const [selected,setSelected]=useState(""),[sku,setSku]=useState(""),[error,setError]=useState("");
 const product=rules.find(r=>r.id===selected);
 function scan(){try{const p=findRwProductSku(rules,sku);setSelected(p.id);setError("");setSku("");}catch(e){setError(explain(e));}}
 return <section className="space-y-3 rounded-xl border bg-white p-4">
 <div><h2 className="text-lg font-bold">ทะเบียนสินค้า · หน่วยขายและระดับราคา</h2><p className="text-sm text-slate-600">UAT เท่านั้น · เลือกสินค้าจากสาขาปัจจุบัน · สแกน SKU ด้วยเครื่องอ่านบาร์โค้ดหรือกรอกเอง</p></div>
 <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();scan();}}>
 <label className="min-w-0 flex-1 text-sm">SKU / Barcode<input autoComplete="off" maxLength={40} value={sku} onChange={e=>setSku(e.target.value)} className={field} disabled={invalidated}/></label>
 <button className={action} disabled={!sku.trim()||invalidated}>ค้นหารหัสตรงกัน</button></form>
 <label className="grid gap-1 text-sm">สินค้า<select className={field} value={selected} onChange={e=>{setSelected(e.target.value);setError("");}} disabled={invalidated}><option value="">เลือกสินค้า</option>{rules.map(p=><option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}</select></label>
 {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
 {product&&<PricingEditor key={product.id+":"+product.revision} rule={product} canConfigure={canConfigure} blocked={blocked} invalidated={invalidated} onInvalidate={onInvalidate}/>}
 {invalidated&&<div role="status" className="rounded-lg bg-amber-50 p-3 text-sm"><p>ต้องโหลด Catalog ใหม่ก่อนใช้ตะกร้า เพื่อไม่ใช้ราคาเดิมหลังการบันทึก</p><button type="button" className={action} onClick={()=>window.location.reload()}>โหลดข้อมูลใหม่</button></div>}
 </section>;
}
function PricingEditor({rule,canConfigure,blocked,invalidated,onInvalidate}:{rule:RwMasterRule;canConfigure:boolean;blocked:boolean;invalidated:boolean;onInvalidate:()=>void}){
 const [draft,setDraft]=useState<RwPricingDraft>(()=>initialRwPricingDraft(rule)),[unit,setUnit]=useState<Unit>("piece"),[quantity,setQuantity]=useState("1"),[mode,setMode]=useState<RwPriceMode>("wholesale"),[status,setStatus]=useState(""),[busy,setBusy]=useState(false);
 const running=useRef(false);
 const readonly=!canConfigure||invalidated||busy;
 let quote:ReturnType<typeof quoteRwPricingDraft>|null=null,validation="";
 try{quote=quoteRwPricingDraft(rule,draft,unit,quantity,mode);}catch(e){validation=explain(e);}
 function changeTier(index:number,key:"minimum"|"price",value:string){setDraft(old=>({...old,tiers:old.tiers.map((tier,i)=>i===index?{...tier,[key]:value}:tier)}));}
 async function save(){
  if(running.current||readonly||blocked)return;
  let input:ReturnType<typeof buildRwMasterSave>;
  try{input=buildRwMasterSave(rule,draft);}catch(e){setStatus(explain(e));return;}
  running.current=true;setBusy(true);setStatus("");onInvalidate();
  try{const r=await fetch("/api/backoffice/rw-sales-preview",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),cache:"no-store",signal:AbortSignal.timeout(10000)});const j=await r.json();if(!r.ok||j.data?.id!==rule.id||typeof j.data?.revision!=="string"||!Number.isFinite(Date.parse(j.data.revision))||j.data?.checkoutEnabled!==false)throw new Error(j.error?.code??"RW_PRICE_SAVE_FAILED");setStatus("บันทึกหน่วยขายและราคาส่งระดับเดียวใน UAT แล้ว กรุณาโหลดข้อมูลใหม่");}catch(e){setStatus(explain(e)+" · ตรวจสอบข้อมูลก่อนส่งใหม่");}finally{running.current=false;setBusy(false);}
 }
 return <div className="space-y-3 border-t pt-3">
 <p className="text-sm font-bold">{rule.name} · {rule.sku} · ราคาปลีก {money(rule.retailMinor)}/ชิ้น</p>
 <div className="grid gap-2 sm:grid-cols-2"><label className="text-sm">จำนวนชิ้นต่อแพ็ก<input className={field} inputMode="numeric" maxLength={9} value={draft.pack} disabled={readonly} onChange={e=>setDraft(old=>({...old,pack:e.target.value}))} placeholder="ไม่กำหนด"/></label><label className="text-sm">จำนวนชิ้นต่อลัง<input className={field} inputMode="numeric" maxLength={9} value={draft.carton} disabled={readonly} onChange={e=>setDraft(old=>({...old,carton:e.target.value}))} placeholder="ไม่กำหนด"/></label></div>
 <div className="space-y-2"><h3 className="font-semibold">ราคาส่งตามจำนวน (ราคาต่อชิ้น)</h3>{draft.tiers.map((tier,i)=><div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2"><label className="min-w-0 text-sm">ขั้นต่ำ (ชิ้น)<input className={field} inputMode="numeric" maxLength={9} value={tier.minimum} disabled={readonly} onChange={e=>changeTier(i,"minimum",e.target.value)}/></label><label className="min-w-0 text-sm">บาท/ชิ้น<input className={field} inputMode="decimal" maxLength={15} value={tier.price} disabled={readonly} onChange={e=>changeTier(i,"price",e.target.value)}/></label><button type="button" className={action} aria-label={"ลบระดับ "+(i+1)} disabled={readonly} onClick={()=>setDraft(old=>({...old,tiers:old.tiers.filter((_,n)=>n!==i)}))}>ลบ</button></div>)}
 <button type="button" className={action} disabled={readonly||draft.tiers.length>=MAX_RW_DRAFT_TIERS} onClick={()=>setDraft(old=>({...old,tiers:[...old.tiers,{minimum:"",price:""}]}))}>+ เพิ่มระดับราคา</button>
 {draft.tiers.length>1&&<p role="status" className="rounded bg-amber-50 p-2 text-sm text-amber-900">หลายระดับเป็นแบบร่างสำหรับทดลองคำนวณเท่านั้น ไม่ถูกบันทึกและไม่ถูกนำไปขายจริง</p>}</div>
 <div className="space-y-2 rounded-lg bg-slate-50 p-3"><h3 className="font-semibold">ทดลองคำนวณ (ก่อนภาษี/ส่วนลด)</h3><div className="grid gap-2 sm:grid-cols-3"><label className="text-sm">รูปแบบ<select className={field} value={mode} onChange={e=>setMode(e.target.value==="retail"?"retail":"wholesale")}><option value="retail">ปลีก</option><option value="wholesale">ส่ง</option></select></label><label className="text-sm">หน่วย<select className={field} value={unit} onChange={e=>setUnit(e.target.value as Unit)}><option value="piece">ชิ้น</option><option value="pack">แพ็ก</option><option value="carton">ลัง</option></select></label><label className="text-sm">จำนวน<input className={field} inputMode="numeric" maxLength={9} value={quantity} onChange={e=>setQuantity(e.target.value)}/></label></div>
 {quote?<div className="text-sm" aria-live="polite">{quote.baseQuantity.toLocaleString("th-TH")} ชิ้น × {money(quote.unitPriceSatang)} = <strong>{money(quote.lineTotalSatang)}</strong><p>{quote.appliedTier===null?"ราคาปลีก":"ราคาส่งขั้นต่ำ "+quote.appliedTier+" ชิ้น"}</p></div>:<p role="alert" className="text-sm text-red-700">{validation}</p>}</div>
 {!canConfigure&&<p className="text-sm text-slate-600">สิทธิ์อ่านเท่านั้น · เจ้าของร้านเท่านั้นที่บันทึกได้</p>}
 {blocked&&<p className="text-sm text-amber-800">ล้างตะกร้าและตรวจสอบคำขอค้างก่อนบันทึกราคา</p>}
 <button type="button" className={action+" bg-blue-700 text-white"} disabled={readonly||blocked||draft.tiers.length>1||!rule.revision} onClick={()=>void save()}>{busy?"กำลังบันทึก":"บันทึกหน่วยและราคาส่งระดับเดียว (UAT)"}</button>
 {status&&<p role="status" className="text-sm">{status}</p>}
 </div>;
}
