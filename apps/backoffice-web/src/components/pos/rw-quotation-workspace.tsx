"use client";
import {useRef,useState} from "react";
import {parseRwQuotationCreate} from "@/lib/retail-wholesale/quotation";
import type {Rule,CartLine,RwPriceMode} from "@/lib/retail-wholesale/sales-preview";
const field="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const button="min-h-10 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50";
const base="/api/backoffice/rw-sales-preview";
const money=(n:number)=>new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB"}).format(n/100);
type Fiscal={subtotalMinor:number;discountMinor:number;vatMinor:number;grandTotalMinor:number};
type Quote={id:string;quotationNo:string;customerName:string|null;expiresAt:string;terms:string;fiscal:Fiscal;lines:{productId:string;sku:string;name:string;unit:string;quantity:number;pricing:{baseQuantity:number;unitPriceSatang:number;lineTotalSatang:number}}[];checkoutEnabled:false;stockReserved:false};
type SalesOrder={quotationId:string;salesOrderNo:string;status:"pending_fulfillment";checkoutEnabled:false;stockReserved:false;paymentRecorded:false};
function record(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("RW_QUOTATION_RESPONSE");return v as Record<string,unknown>;}
function minor(v:unknown){return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=999999999999;}
function quote(v:unknown,id:string):Quote{
 const d=record(v),f=record(d.fiscal);
 if(d.id!==id||d.quotationNo!=="QT-"+id||d.checkoutEnabled!==false||d.stockReserved!==false||typeof d.expiresAt!=="string"||!Number.isFinite(Date.parse(d.expiresAt))||typeof d.terms!=="string"||(d.customerName!==null&&typeof d.customerName!=="string")||!Array.isArray(d.lines)||!d.lines.length||d.lines.length>100||![f.subtotalMinor,f.discountMinor,f.vatMinor,f.grandTotalMinor].every(minor))throw new Error("RW_QUOTATION_RESPONSE");
 for(const raw of d.lines){const l=record(raw),p=record(l.pricing);if(typeof l.productId!=="string"||typeof l.sku!=="string"||typeof l.name!=="string"||!["piece","pack","carton"].includes(String(l.unit))||!minor(l.quantity)||!minor(p.baseQuantity)||!minor(p.unitPriceSatang)||!minor(p.lineTotalSatang))throw new Error("RW_QUOTATION_RESPONSE");}
 return d as unknown as Quote;
}
function order(v:unknown,id:string):SalesOrder{
 const d=record(v);if(d.quotationId!==id||d.salesOrderNo!=="SO-"+id||d.status!=="pending_fulfillment"||d.checkoutEnabled!==false||d.stockReserved!==false||d.paymentRecorded!==false)throw new Error("RW_QUOTATION_RESPONSE");return d as unknown as SalesOrder;
}
export function RwQuotationWorkspace({rules,cart,mode,customer,promotionRevision,policyRef,policyRevision,blocked}:{rules:(Rule&{revision?:string})[];cart:CartLine[];mode:RwPriceMode;customer:string;promotionRevision:number;policyRef:string;policyRevision:string;blocked:boolean}){
 const [days,setDays]=useState("7"),[terms,setTerms]=useState(""),[lookup,setLookup]=useState(""),[current,setCurrent]=useState<Quote|null>(null),[so,setSo]=useState<SalesOrder|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[pending,setPending]=useState<ReturnType<typeof parseRwQuotationCreate>|null>(null),[accept,setAccept]=useState(false);
 const running=useRef(false);
 async function run(fn:()=>Promise<void>){if(running.current||blocked)return;running.current=true;setBusy(true);setError("");try{await fn();}catch{setError("Server ยังไม่ยืนยันผล · ตรวจสอบข้อมูลหรือเรียกเลขเดิมซ้ำ ห้ามสร้างเลขใหม่แทนคำขอเดิมโดยไม่ตรวจสอบ");}finally{running.current=false;setBusy(false);}}
 async function post(view:string,payload:unknown){const res=await fetch(base+"?view="+view,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),cache:"no-store",signal:AbortSignal.timeout(10000)});const j=await res.json();if(!res.ok)throw new Error("RW_QUOTATION_UNAVAILABLE");return j.data as unknown;}
 function create(){void run(async()=>{
  const req=pending??parseRwQuotationCreate({id:crypto.randomUUID(),memberId:customer||null,promotionRevision,priceMode:mode,policyId:policyRef,policyRevision:Number(policyRevision),validDays:Number(days),terms,lines:cart.map(l=>({product_id:l.productId,unit:l.unit,quantity:l.quantity,revision:rules.find(r=>r.id===l.productId)?.revision}))});
  setPending(req);setLookup(req.id);setCurrent(null);setSo(null);setAccept(false);
  const q=quote(await post("quotation-create",req),req.id);setCurrent(q);setPending(null);
 });}
 function load(){void run(async()=>{const id=lookup.trim().toLowerCase();if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))throw new Error("RW_QUOTATION_INVALID");const res=await fetch(base+"?view=quotation&id="+encodeURIComponent(id),{cache:"no-store",signal:AbortSignal.timeout(10000)});const j=await res.json();if(!res.ok||j.data?.checkoutEnabled!==false)throw new Error("RW_QUOTATION_UNAVAILABLE");const q=quote(j.data.quotation,id);const o=j.data.salesOrder===null?null:order(j.data.salesOrder,id);setCurrent(q);setSo(o);setAccept(false);if(pending?.id===id)setPending(null);});}
 function convert(){if(!current||!accept||pending)return;void run(async()=>{const o=order(await post("quotation-convert",{id:current.id}),current.id);setSo(o);setAccept(false);});}
 return <section className="space-y-3 rounded-xl border bg-white p-4">
 <h3 className="font-bold">ใบเสนอราคา / ใบสั่งขาย · UAT</h3><p className="text-sm text-amber-900">ใช้สินค้าในตะกร้า สมาชิกที่เลือก และกฎราคาจาก Server · ไม่ใช่ใบกำกับภาษี · ไม่ตัดสต๊อก ไม่รับชำระ ไม่ลงบัญชี</p>
 <div className="grid gap-2 sm:grid-cols-2"><label className="text-sm">อายุใบเสนอราคา (วัน)<input className={field} type="number" min="1" max="30" step="1" value={days} disabled={blocked||busy||!!pending} onChange={e=>setDays(e.target.value)}/></label><label className="text-sm">เงื่อนไขการชำระเงิน<textarea className={field} maxLength={500} value={terms} disabled={blocked||busy||!!pending} onChange={e=>setTerms(e.target.value)}/></label></div>
 <button type="button" className={button+" bg-blue-700 text-white"} disabled={blocked||busy||(!pending&&(!cart.length||!policyRef))} onClick={create}>{pending?"ส่งคำขอเลขเดิมอีกครั้ง":"สร้างใบเสนอราคาจากตะกร้า"}</button>
 {pending&&<p className="text-sm break-all">คำขอที่ยังไม่ยืนยัน: {pending.id} · ใช้เลขเดิมตรวจสอบก่อนดำเนินการต่อ</p>}
 <div className="flex flex-wrap items-end gap-2"><label className="text-sm flex-1 min-w-0">เรียกเอกสารด้วย UUID<input className={field} maxLength={36} value={lookup} disabled={blocked||busy||!!pending} onChange={e=>setLookup(e.target.value)}/></label><button type="button" className={button} disabled={blocked||busy||!lookup.trim()} onClick={load}>โหลดเอกสาร</button></div>
 {current&&<div className="space-y-2 rounded border p-3 text-sm"><p className="font-bold break-all">{current.quotationNo}</p><p>ลูกค้า: {current.customerName??"ทั่วไป"}</p><p>หมดอายุ: {new Date(current.expiresAt).toLocaleString("th-TH",{timeZone:"Asia/Bangkok"})}</p><p>เงื่อนไข: {current.terms||"ไม่ระบุ"}</p><div className="overflow-x-auto"><table className="w-full text-left"><thead><tr><th>สินค้า</th><th>จำนวน</th><th>ยอดก่อนลด</th></tr></thead><tbody>{current.lines.map(l=><tr key={l.productId}><td>{l.sku} · {l.name}</td><td>{l.quantity} {l.unit}</td><td>{money(l.pricing.lineTotalSatang)}</td></tr>)}</tbody></table></div><p>ยอดก่อนลด {money(current.fiscal.subtotalMinor)} · ส่วนลด {money(current.fiscal.discountMinor)} · VAT {money(current.fiscal.vatMinor)}</p><p className="font-bold">ยอดสุทธิ {money(current.fiscal.grandTotalMinor)}</p>
 {so?<div className="rounded bg-slate-50 p-2"><p className="font-bold break-all">{so.salesOrderNo}</p><p>รอดำเนินการส่งมอบ · ยังไม่จองสต๊อกหรือรับเงิน</p></div>:<><label className="flex gap-2"><input type="checkbox" checked={accept} disabled={blocked||busy||!!pending} onChange={e=>setAccept(e.target.checked)}/>ยืนยันว่าลูกค้าตกลงใบเสนอราคาแล้ว</label><button type="button" className={button} disabled={blocked||busy||!accept||!!pending} onClick={convert}>แปลงเป็นใบสั่งขาย (UAT)</button></>}
 </div>}
 {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
 </section>;
}
