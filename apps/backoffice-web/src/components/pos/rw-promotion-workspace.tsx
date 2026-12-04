"use client";
import {useState} from "react";
import {priceMinor,type Rule,type CartLine,type RwPriceMode} from "@/lib/retail-wholesale/sales-preview";
import {quoteRwPromotionCart,validateRwPromotionRules,type RwPromotionRule} from "@/lib/retail-wholesale/promotion-pricing";
const field="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const button="min-h-10 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50";
const money=(n:number)=>new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB"}).format(n/100);
const groups=[{id:"dealer",name:"ตัวแทนจำหน่าย"},{id:"vip",name:"ลูกค้า VIP"},{id:"member",name:"สมาชิก"}];
const groupName=(id:string|null)=>groups.find(g=>g.id===id)?.name??"ทุกกลุ่ม";
function whole(s:string,min:number,max:number){if(!/^\d{1,9}$/.test(s)||Number(s)<min||Number(s)>max)throw new Error("RW_INVALID_PROMOTION");return Number(s);}
function day(s:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw new Error("RW_PROMOTION_TIME");const d=new Date(s+"T00:00:00+07:00");if(!Number.isFinite(d.valueOf())||new Date(d.valueOf()+7*3600000).toISOString().slice(0,10)!==s)throw new Error("RW_PROMOTION_TIME");return d.toISOString();}
export function RwPromotionWorkspace({rules,cart,mode,blocked,canConfigure}:{rules:Rule[];cart:CartLine[];mode:RwPriceMode;blocked:boolean;canConfigure:boolean}){
 const [promotions,setPromotions]=useState<RwPromotionRule[]>([]),[group,setGroup]=useState(""),[product,setProduct]=useState(""),[target,setTarget]=useState(""),[saleMode,setSaleMode]=useState<RwPromotionRule["mode"]>("both"),[min,setMin]=useState("1"),[priority,setPriority]=useState("100"),[kind,setKind]=useState<"unit_price"|"percent">("percent"),[value,setValue]=useState("5"),[start,setStart]=useState(""),[end,setEnd]=useState(""),[error,setError]=useState(""),[asOf,setAsOf]=useState("");
 const editable=canConfigure&&!blocked;
 let quote:ReturnType<typeof quoteRwPromotionCart>|null=null,quoteError="";
 if(cart.length&&asOf&&!blocked){try{quote=quoteRwPromotionCart({rules,cart,mode,promotions,context:{groupId:group||null,asOf},vat:{mode:"disabled",rateBps:0},maxDiscountBps:10000});}catch{quoteError="ไม่สามารถประเมินโปรโมชั่นจากข้อมูลปัจจุบันได้";}}
 function add(){
  if(!editable)return;
  try{
   if(!rules.some(r=>r.id===product))throw new Error("RW_INVALID_PROMOTION");
   const n=priceMinor(value.trim());if(n===null||kind==="percent"&&n>=10000)throw new Error("RW_INVALID_PROMOTION");
   const next=validateRwPromotionRules([...promotions,{id:crypto.randomUUID(),productId:product,groupId:target||null,mode:saleMode,minimumBaseUnits:whole(min,1,999999999),priority:whole(priority,0,1000),startsAt:day(start),endsAt:day(end),benefit:kind==="percent"?{kind:"percent",bps:n}:{kind:"unit_price",unitMinor:n}}]);
   setPromotions(next);setError("");setAsOf(new Date().toISOString());
  }catch{setError("ตรวจสอบสินค้า จำนวนขั้นต่ำ ราคา/เปอร์เซ็นต์ ลำดับ และวันสิ้นสุด (ต้องหลังวันเริ่มต้น)");}
 }
 return <section className="space-y-3 rounded-xl border bg-white p-4">
 <h2 className="text-lg font-bold">โปรโมชั่นและราคาตามกลุ่มลูกค้า</h2>
 <p className="rounded bg-amber-50 p-3 text-sm text-amber-900">ทดลองในหน้าขาย UAT เท่านั้น · กฎและกลุ่มเป็นข้อมูลจำลองในหน้านี้ ไม่บันทึก CRM หรือฐานข้อมูล ไม่ส่งไป Checkout API ไม่เปลี่ยนยอดรับเงินจริงหรือยอดตะกร้าหลัก</p>
 {canConfigure&&<form className="grid gap-2 sm:grid-cols-2" onSubmit={e=>{e.preventDefault();add();}}>
 <label className="text-sm">สินค้า<select className={field} required value={product} disabled={!editable} onChange={e=>setProduct(e.target.value)}><option value="">เลือกสินค้า</option>{rules.map(r=><option key={r.id} value={r.id}>{r.sku} · {r.name}</option>)}</select></label>
 <label className="text-sm">กลุ่มที่ได้รับสิทธิ์<select className={field} value={target} disabled={!editable} onChange={e=>setTarget(e.target.value)}><option value="">ทุกกลุ่ม</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
 <label className="text-sm">โหมดขาย<select className={field} value={saleMode} disabled={!editable} onChange={e=>setSaleMode(e.target.value as RwPromotionRule["mode"])}><option value="both">ทั้งสองโหมด</option><option value="retail">ปลีก</option><option value="wholesale">ส่ง</option></select></label>
 <label className="text-sm">ขั้นต่ำ (ชิ้น)<input className={field} inputMode="numeric" required maxLength={9} value={min} disabled={!editable} onChange={e=>setMin(e.target.value)}/></label>
 <label className="text-sm">ประเภท<select className={field} value={kind} disabled={!editable} onChange={e=>setKind(e.target.value==="percent"?"percent":"unit_price")}><option value="percent">ส่วนลด %</option><option value="unit_price">ราคาพิเศษต่อชิ้น</option></select></label>
 <label className="text-sm">{kind==="percent"?"ส่วนลด (%)":"บาทต่อชิ้น"}<input className={field} required inputMode="decimal" value={value} maxLength={15} disabled={!editable} onChange={e=>setValue(e.target.value)}/></label>
 <label className="text-sm">ลำดับ (มากกว่าชนะ)<input className={field} required inputMode="numeric" value={priority} maxLength={4} disabled={!editable} onChange={e=>setPriority(e.target.value)}/></label>
 <label className="text-sm">เริ่มต้น (เวลาไทย)<input className={field} type="date" required value={start} disabled={!editable} onChange={e=>setStart(e.target.value)}/></label>
 <label className="text-sm">สิ้นสุด (ไม่รวมวันนี้)<input className={field} type="date" required value={end} disabled={!editable} onChange={e=>setEnd(e.target.value)}/></label>
 <button className={button+" self-end bg-blue-700 text-white"} disabled={!editable||promotions.length>=200}>เพิ่มกฎทดลอง</button>
 </form>}
 {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
 {promotions.map(p=><div className="flex flex-wrap items-center gap-2 border-t pt-2 text-sm" key={p.id}><span className="flex-1">{rules.find(r=>r.id===p.productId)?.sku??"ไม่พบสินค้า"} · {groupName(p.groupId)} · {p.minimumBaseUnits} ชิ้นขึ้นไป · {p.benefit.kind==="percent"?p.benefit.bps/100+"%":money(p.benefit.unitMinor)+"/ชิ้น"} · ลำดับ {p.priority}</span><button type="button" className={button} disabled={!editable} onClick={()=>setPromotions(old=>old.filter(x=>x.id!==p.id))}>ลบ</button></div>)}
 <div className="space-y-2 rounded-lg bg-slate-50 p-3">
 <label className="text-sm">กลุ่มลูกค้าทดลอง<select className={field} value={group} disabled={blocked} onChange={e=>{setGroup(e.target.value);setAsOf(new Date().toISOString());}}><option value="">ลูกค้าทั่วไป</option>{groups.map(g=><option value={g.id} key={g.id}>{g.name}</option>)}</select></label>
 <button type="button" className={button} disabled={blocked||!cart.length} onClick={()=>setAsOf(new Date().toISOString())}>ประเมินโปรโมชั่นจากตะกร้าปัจจุบัน</button>
 {!cart.length&&<p className="text-sm">เพิ่มสินค้าในตะกร้าเพื่อทดลอง</p>}
 {quoteError&&<p role="alert" className="text-sm text-red-700">{quoteError}</p>}
 {quote&&<div aria-live="polite" className="space-y-1 text-sm">{quote.lines.map(l=><p key={l.productId}>{l.name} · {l.baseQuantity} ชิ้น · {l.promotionId?"ใช้กฎลำดับ "+promotions.find(p=>p.id===l.promotionId)?.priority:"ไม่เข้าเงื่อนไข"} · ลด {money(l.promotionMinor)} · คงเหลือ {money(l.netMinor)}</p>)}<p>ราคาพื้นฐาน {money(quote.fiscal.subtotalMinor)} · ส่วนลด {money(quote.fiscal.discountMinor)}</p><p className="font-bold">ยอดประเมินก่อน VAT {money(quote.fiscal.grandTotalMinor)}</p><p>ไม่ใช่ยอดชำระเงิน · เวลาประเมิน {new Date(quote.asOf).toLocaleString("th-TH",{timeZone:"Asia/Bangkok"})}</p></div>}
 </div></section>;
}
