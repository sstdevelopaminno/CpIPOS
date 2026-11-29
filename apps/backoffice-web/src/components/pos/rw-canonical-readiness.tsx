"use client";
import {useEffect,useState,useCallback} from "react";
import {priceMinor,type Rule} from "@/lib/retail-wholesale/sales-preview";
type CatalogRule=Rule&{revision:string};
type Readiness={shiftOpen:boolean;memberCount:number|null};
type CanonicalOrder={order:{id:string;order_no:string;status:string;grand_total:number;paid_total:number;tax_total:number};lines:{id:string;quantity:number;unit_price:number;line_total:number}[]};
const endpoint="/api/backoffice/rw-sales-preview";
const field="rounded border border-slate-300 bg-white p-2 text-sm text-slate-900";
const primary="rounded bg-blue-700 px-3 py-2 text-white font-bold disabled:opacity-50";
export function RwCanonicalReadiness(){
 const [ready,setReady]=useState<Readiness|null>(null),[rules,setRules]=useState<CatalogRule[]>([]),[canConfigure,setCanConfigure]=useState(false),[id,setId]=useState(""),[price,setPrice]=useState(""),[minimum,setMinimum]=useState(""),[pack,setPack]=useState(""),[carton,setCarton]=useState("");
 const [orderId,setOrderId]=useState(""),[order,setOrder]=useState<CanonicalOrder|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const get=useCallback(async(q:string,signal?:AbortSignal)=>{const r=await fetch(endpoint+q,{cache:"no-store",signal});const j=await r.json();if(!r.ok||!j.data)throw new Error(j.error?.code??"RW_UNAVAILABLE");return j.data;},[]);
 const reload=useCallback(async(signal?:AbortSignal)=>{const [r,c]=await Promise.all([get("?view=readiness",signal),get("",signal)]);if(!signal?.aborted){setReady(r);setRules(c.rules);setCanConfigure(c.canConfigure);}},[get]);
 useEffect(()=>{const c=new AbortController();void reload(c.signal).catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:"RW_UNAVAILABLE");});return()=>c.abort();},[reload]);
 function choose(value:string){const p=rules.find(r=>r.id===value);setId(value);setPrice(p?.wholesaleMinor==null?"":String(p.wholesaleMinor/100));setMinimum(p?.minimum==null?"":String(p.minimum));setPack(p?.pack==null?"":String(p.pack));setCarton(p?.carton==null?"":String(p.carton));}
 async function save(){if(busy)return;setBusy(true);setError("");setNotice("");try{
 const p=rules.find(r=>r.id===id);if(!p)throw new Error("RW_PRODUCT_NOT_FOUND");
 const minor=price.trim()?priceMinor(price):null;if(price.trim()&&minor===null)throw new Error("RW_INVALID_WHOLESALE");
 const n=(s:string)=>s.trim()?Number(s):null;
 const r=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({productId:id,revision:p.revision,wholesaleMinor:minor,minimum:n(minimum),pack:n(pack),carton:n(carton)})});const j=await r.json();if(!r.ok||j.error)throw new Error(j.error?.code??"RW_SAVE_FAILED");
 setNotice("บันทึกเฉพาะ Catalog ทดสอบแล้ว · โหลดหน้าใหม่ก่อนจำลองราคา");await reload();
 }catch(e){setError(e instanceof Error?e.message:"RW_SAVE_FAILED");}finally{setBusy(false);}}
 return <section className="space-y-3 bg-slate-100 p-4 text-slate-900"><h1 className="text-xl font-bold">RW Integration Lab — แยกจากหน้าขายจริง</h1>
 <p className="text-sm">ไม่เปลี่ยนหน้าขายหรือขั้นตอนชำระเดิม · ไม่มีคำสั่งสร้างออเดอร์ รับชำระ คืนเงิน หรือ GL ใน Lab</p>
 {ready&&<p className="text-sm">กะที่ผูกกับเครื่อง: {ready.shiftOpen?"เปิด":"ยังไม่ยืนยัน"} · สมาชิกที่ใช้งานในสาขา: {ready.memberCount??"ตรวจสอบไม่ได้"} (ไม่ใช่วงเงินเครดิต)</p>}
 {error&&<p role="alert" className="text-red-800">{error}</p>}{notice&&<p role="status">{notice}</p>}
 {canConfigure&&<form className="space-y-2 rounded border bg-white p-3" onSubmit={e=>{e.preventDefault();void save();}}>
 <h2 className="font-bold">ตั้งค่าราคาส่งและหน่วยสินค้า (UAT)</h2><fieldset disabled={busy} className="grid gap-2 sm:grid-cols-2">
 <label className="grid gap-1">สินค้า<select className={field} required value={id} onChange={e=>choose(e.target.value)}><option value="">เลือกสินค้า</option>{rules.map(r=><option key={r.id} value={r.id}>{r.sku} · {r.name}</option>)}</select></label>
 <label className="grid gap-1">ราคาส่งต่อชิ้น (บาท)<input className={field} inputMode="decimal" value={price} onChange={e=>setPrice(e.target.value)}/></label>
 {([["ขั้นต่ำชิ้น",minimum,setMinimum],["ชิ้นต่อแพ็ก",pack,setPack],["ชิ้นต่อลัง",carton,setCarton]] as const).map(([label,value,setter])=><label key={label} className="grid gap-1">{label}<input className={field} type="number" min="1" step="1" value={value} onChange={e=>setter(e.target.value)}/></label>)}
 <button className={primary} disabled={!id||busy} type="submit">บันทึกค่าทดสอบ</button></fieldset></form>}
 <form className="space-y-2 rounded border bg-white p-3" onSubmit={e=>{e.preventDefault();setOrder(null);setError("");void get("?view=order&orderId="+encodeURIComponent(orderId)).then(setOrder).catch(e=>setError(e instanceof Error?e.message:"RW_ORDER_UNAVAILABLE"));}}>
 <h2 className="font-bold">ตรวจสอบออเดอร์เดิม (อ่านอย่างเดียว)</h2><label className="grid gap-1">Order UUID<input className={field} required value={orderId} onChange={e=>setOrderId(e.target.value)}/></label><button type="submit" className={primary}>ตรวจสอบ</button>
 {order&&<p className="text-sm">{order.order.order_no} · {order.order.status} · ยอดรวม {order.order.grand_total} · paid_total {order.order.paid_total} · VAT {order.order.tax_total} · {order.lines.length} รายการ (ยังไม่ยืนยันการกระทบยอด GL/คืนเงิน)</p>}
 </form></section>;
}
