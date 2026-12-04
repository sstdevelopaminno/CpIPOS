"use client";
import {useEffect,useRef,useState} from "react";
import {RwMemberSearch} from "./rw-member-search";
import {RwQuotationWorkspace} from "./rw-quotation-workspace";
import {priceMinor,quoteCart,type Rule,type CartLine,type RwPriceMode} from "@/lib/retail-wholesale/sales-preview";
import {buildRwCheckoutIntent} from "@/lib/retail-wholesale/checkout-request";
import {parseRwPromotionConfig,type RwPromotionConfig} from "@/lib/retail-wholesale/promotion-persistence";
import type {RwPromotionRule} from "@/lib/retail-wholesale/promotion-pricing";
const field="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const button="min-h-10 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50";
const money=(n:number)=>new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB"}).format(n/100);
const endpoint="/api/backoffice/rw-sales-preview?view=promotion-config";
function whole(s:string,min:number,max:number){if(!/^\d{1,9}$/.test(s)||Number(s)<min||Number(s)>max)throw new Error("RW_INVALID_PROMOTION");return Number(s);}
function day(s:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw new Error("RW_PROMOTION_TIME");const d=new Date(s+"T00:00:00+07:00");if(!Number.isFinite(d.valueOf())||new Date(d.valueOf()+7*3600000).toISOString().slice(0,10)!==s)throw new Error("RW_PROMOTION_TIME");return d.toISOString();}
function readConfig(v:unknown){if(!v||typeof v!=="object"||!("checkoutEnabled" in v)||v.checkoutEnabled!==false)throw new Error("RW_PROMOTION_CONFIG_UNAVAILABLE");const {checkoutEnabled,...config}=v;void checkoutEnabled;return parseRwPromotionConfig(config);}
type Quote={key:string;subtotal:number;discount:number;vat:number;total:number;groupId:string|null;asOf:string};
export function RwPromotionWorkspace({rules,cart,mode,blocked,canConfigure,policyRef,policyRevision}:{rules:(Rule&{revision?:string})[];cart:CartLine[];mode:RwPriceMode;blocked:boolean;canConfigure:boolean;policyRef:string;policyRevision:string}){
 const [saved,setSaved]=useState<RwPromotionConfig|null>(null),[draft,setDraft]=useState<RwPromotionConfig|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[reload,setReload]=useState(0);
 const [groupName,setGroupName]=useState(""),[memberId,setMemberId]=useState(""),[memberGroup,setMemberGroup]=useState(""),[customer,setCustomer]=useState(""),[product,setProduct]=useState(""),[target,setTarget]=useState(""),[saleMode,setSaleMode]=useState<RwPromotionRule["mode"]>("both"),[min,setMin]=useState("1"),[priority,setPriority]=useState("100"),[kind,setKind]=useState<"unit_price"|"percent">("percent"),[value,setValue]=useState("5"),[start,setStart]=useState(""),[end,setEnd]=useState(""),[quote,setQuote]=useState<Quote|null>(null);
 const running=useRef(false);
 useEffect(()=>{const c=new AbortController();void fetch(endpoint,{cache:"no-store",signal:c.signal}).then(async r=>{const j=await r.json();if(!r.ok)throw new Error("RW_PROMOTION_CONFIG_UNAVAILABLE");const cfg=readConfig(j.data);if(!c.signal.aborted){setSaved(cfg);setDraft(cfg);setUncertain(false);setError("");}}).catch(()=>{if(!c.signal.aborted){setSaved(null);setDraft(null);setError("ยังโหลดกฎจากฐานข้อมูล UAT ไม่ได้");}});return()=>c.abort();},[reload]);
 const dirty=JSON.stringify(saved)!==JSON.stringify(draft);
 const editable=canConfigure&&!blocked&&!busy&&!uncertain&&!!draft;
 const quoteKey=JSON.stringify([saved?.revision,customer,cart,mode,policyRef,policyRevision,rules.map(r=>[r.id,r.revision])]);
 const visibleQuote=quote?.key===quoteKey&&!dirty&&!uncertain&&!blocked?quote:null;
 function edit(fn:(c:RwPromotionConfig)=>RwPromotionConfig){if(!editable||!draft)return;try{setDraft(parseRwPromotionConfig(fn(draft)));setError("");setQuote(null);}catch{setError("ข้อมูลกลุ่ม สมาชิก หรือโปรโมชั่นไม่ถูกต้อง");}}
 async function save(){
  if(!editable||!draft||!dirty||running.current)return;
  running.current=true;setBusy(true);setError("");setQuote(null);
  try{const r=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(draft),cache:"no-store",signal:AbortSignal.timeout(10000)});const j=await r.json();if(!r.ok)throw new Error(j.error?.code??"RW_PROMOTION_SAVE_FAILED");const cfg=readConfig(j.data);if(cfg.revision!==draft.revision+1)throw new Error("RW_PROMOTION_SAVE_FAILED");setSaved(cfg);setDraft(cfg);}catch{setUncertain(true);setError("บันทึกไม่ยืนยันหรือ Revision เปลี่ยนแล้ว · โหลดข้อมูลใหม่ก่อนส่งซ้ำ");}finally{running.current=false;setBusy(false);}
 }
 function addPromotion(){if(!editable)return;try{if(!rules.some(r=>r.id===product))throw new Error("RW_INVALID_PROMOTION");const n=priceMinor(value.trim());if(n===null||kind==="percent"&&n>=10000)throw new Error("RW_INVALID_PROMOTION");const rule:RwPromotionRule={id:crypto.randomUUID(),productId:product,groupId:target||null,mode:saleMode,minimumBaseUnits:whole(min,1,999999999),priority:whole(priority,0,1000),startsAt:day(start),endsAt:day(end),benefit:kind==="percent"?{kind:"percent",bps:n}:{kind:"unit_price",unitMinor:n}};edit(c=>({...c,promotions:[...c.promotions,rule]}));}catch{setError("ตรวจสอบข้อมูลสินค้า ราคา จำนวนขั้นต่ำและวันเริ่ม/สิ้นสุด");}}
 async function evaluate(){
  if(blocked||busy||uncertain||dirty||!saved||!cart.length||!policyRef||running.current)return;
  running.current=true;setBusy(true);setQuote(null);setError("");
  try{
   const total=quoteCart(rules,cart,mode).totalMinor,requestId=crypto.randomUUID();
   const checkout=buildRwCheckoutIntent({requestId,rules,cart,priceMode:mode,expectedMinor:total,tender:{cash_minor:total,transfer_minor:0,cash_received_minor:total,evidence_id:null},fiscal:{policy_id:policyRef,revision:Number(policyRevision),bill_discount:null,line_discounts:{}}});
   const selected=customer.trim().toLowerCase()||null;
   const res=await fetch("/api/pos/rw-checkout?view=promotion-quote",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({checkout,memberId:selected,promotionRevision:saved.revision}),cache:"no-store",signal:AbortSignal.timeout(10000)});
   const j=await res.json(),d=j.data,f=d?.fiscal;
   if(!res.ok||d?.checkoutEnabled!==false||d?.readOnly!==true||d?.stockReserved!==false||d?.requestId!==requestId||d?.promotionRevision!==saved.revision||d?.memberId!==selected||!f||![f.subtotalMinor,f.discountMinor,f.vatMinor,f.grandTotalMinor].every(n=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0)||typeof d.asOf!=="string"||(d.groupId!==null&&typeof d.groupId!=="string"))throw new Error("RW_PROMOTION_QUOTE_FAILED");
   setQuote({key:quoteKey,subtotal:f.subtotalMinor,discount:f.discountMinor,vat:f.vatMinor,total:f.grandTotalMinor,groupId:d.groupId,asOf:d.asOf});
  }catch{setError("Server ไม่ยืนยันราคา · ตรวจสอบสมาชิก นโยบาย VAT และโหลดกฎล่าสุด");}finally{running.current=false;setBusy(false);}
 }
 const groups=draft?.groups??[],promotions=draft?.promotions??[];
 const name=(id:string|null)=>id===null?"ทุกกลุ่ม":groups.find(g=>g.id===id)?.name??id;
 return <section className="space-y-3 rounded-xl border bg-white p-4">
 <h2 className="text-lg font-bold">โปรโมชั่นและกลุ่มลูกค้า · UAT</h2>
 <p className="rounded bg-amber-50 p-3 text-sm text-amber-900">บันทึกในฐานข้อมูลทดสอบที่ติดตั้ง Candidate เท่านั้น · Server ตรวจสิทธิ์จากสมาชิกจริงในสาขาทดสอบ · ยอดประเมินไม่ใช่ยอดรับชำระ และไม่เปลี่ยนตะกร้าหลัก</p>
 <div className="flex flex-wrap items-center gap-2"><p>Revision {saved?.revision??"ยังไม่พร้อม"} {dirty?"· มีการแก้ไขที่ยังไม่บันทึก":""}</p><button type="button" className={button} disabled={busy||blocked} onClick={()=>{setSaved(null);setDraft(null);setQuote(null);setReload(n=>n+1);}}>โหลดจากฐานข้อมูลใหม่</button></div>
 {canConfigure&&draft&&<>
 <div className="space-y-2 rounded-lg border p-3"><h3 className="font-semibold">ทะเบียนกลุ่มลูกค้า</h3>
 <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();edit(c=>({...c,groups:[...c.groups,{id:crypto.randomUUID(),name:groupName.trim()}]}));setGroupName("");}}><label className="flex-1 text-sm">ชื่อกลุ่ม<input className={field} value={groupName} maxLength={80} disabled={!editable} onChange={e=>setGroupName(e.target.value)} required/></label><button className={button} disabled={!editable||!groupName.trim()}>เพิ่มกลุ่ม</button></form>
 {groups.map(g=><div key={g.id} className="flex items-center justify-between gap-2 text-sm"><span>{g.name}</span><button type="button" className={button} disabled={!editable||draft.members.some(m=>m.groupId===g.id)||promotions.some(p=>p.groupId===g.id)} onClick={()=>edit(c=>({...c,groups:c.groups.filter(x=>x.id!==g.id)}))}>ลบกลุ่ม</button></div>)}
 <form className="grid gap-2 sm:grid-cols-2" onSubmit={e=>{e.preventDefault();edit(c=>({...c,members:[...c.members.filter(m=>m.memberId!==memberId.trim().toLowerCase()),{memberId:memberId.trim().toLowerCase(),groupId:memberGroup}]}));}}><RwMemberSearch value={memberId} onSelect={setMemberId} disabled={!editable} label="ค้นหาสมาชิกเพื่อกำหนดกลุ่ม"/><label className="text-sm">กลุ่มสมาชิก<select className={field} value={memberGroup} disabled={!editable} onChange={e=>setMemberGroup(e.target.value)} required><option value="">เลือกกลุ่ม</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label><button className={button} disabled={!editable||!memberId||!memberGroup}>กำหนดกลุ่มสมาชิก</button></form>
 {draft.members.map(m=><div key={m.memberId} className="flex flex-wrap items-center gap-2 text-sm"><span className="flex-1 break-all">{m.memberId} · {name(m.groupId)}</span><button type="button" className={button} disabled={!editable} onClick={()=>edit(c=>({...c,members:c.members.filter(x=>x.memberId!==m.memberId)}))}>ยกเลิกสิทธิ์กลุ่ม</button></div>)}</div>
 <form className="grid gap-2 sm:grid-cols-2" onSubmit={e=>{e.preventDefault();addPromotion();}}>
 <label className="text-sm">สินค้า<select className={field} required value={product} disabled={!editable} onChange={e=>setProduct(e.target.value)}><option value="">เลือกสินค้า</option>{rules.map(r=><option key={r.id} value={r.id}>{r.sku} · {r.name}</option>)}</select></label>
 <label className="text-sm">กลุ่มที่ได้รับสิทธิ์<select className={field} value={target} disabled={!editable} onChange={e=>setTarget(e.target.value)}><option value="">ทุกกลุ่ม</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
 <label className="text-sm">โหมดขาย<select className={field} value={saleMode} disabled={!editable} onChange={e=>setSaleMode(e.target.value as RwPromotionRule["mode"])}><option value="both">ทั้งสองโหมด</option><option value="retail">ปลีก</option><option value="wholesale">ส่ง</option></select></label>
 <label className="text-sm">ขั้นต่ำ (ชิ้น)<input className={field} inputMode="numeric" required maxLength={9} value={min} disabled={!editable} onChange={e=>setMin(e.target.value)}/></label>
 <label className="text-sm">ประเภท<select className={field} value={kind} disabled={!editable} onChange={e=>setKind(e.target.value==="percent"?"percent":"unit_price")}><option value="percent">ส่วนลด %</option><option value="unit_price">ราคาพิเศษต่อชิ้น</option></select></label>
 <label className="text-sm">{kind==="percent"?"ส่วนลด (%)":"บาทต่อชิ้น"}<input className={field} required inputMode="decimal" maxLength={15} value={value} disabled={!editable} onChange={e=>setValue(e.target.value)}/></label>
 <label className="text-sm">ลำดับ (มากกว่าชนะ)<input className={field} required inputMode="numeric" maxLength={4} value={priority} disabled={!editable} onChange={e=>setPriority(e.target.value)}/></label>
 <label className="text-sm">เริ่มต้น (เวลาไทย)<input className={field} type="date" required value={start} disabled={!editable} onChange={e=>setStart(e.target.value)}/></label>
 <label className="text-sm">สิ้นสุด (ไม่รวมวันนี้)<input className={field} type="date" required value={end} disabled={!editable} onChange={e=>setEnd(e.target.value)}/></label>
 <button className={button} disabled={!editable||promotions.length>=200}>เพิ่มกฎราคา</button></form>
 {promotions.map(p=><div key={p.id} className="flex flex-wrap items-center gap-2 border-t pt-2 text-sm"><span className="flex-1">{rules.find(r=>r.id===p.productId)?.sku??"ไม่พบสินค้า"} · {name(p.groupId)} · ขั้นต่ำ {p.minimumBaseUnits} · {p.benefit.kind==="percent"?p.benefit.bps/100+"%":money(p.benefit.unitMinor)+"/ชิ้น"} · ลำดับ {p.priority}</span><button type="button" className={button} disabled={!editable} onClick={()=>edit(c=>({...c,promotions:c.promotions.filter(x=>x.id!==p.id)}))}>ลบ</button></div>)}
 <button type="button" className={button+" bg-blue-700 text-white"} disabled={!editable||!dirty} onClick={()=>void save()}>บันทึกกลุ่มและโปรโมชั่น (UAT)</button></>}
 <div className="space-y-2 rounded bg-slate-50 p-3"><RwMemberSearch value={customer} onSelect={setCustomer} disabled={blocked||busy} label="สมาชิกสำหรับประเมินราคา (ไม่เลือก = ทั่วไป)"/><p className="text-sm">ใช้ Policy ID / Revision ในส่วน Checkout API ด้านล่าง · ไม่รับ Group ID จากผู้ขาย</p><button type="button" className={button} disabled={blocked||busy||uncertain||dirty||!saved||!cart.length||!policyRef} onClick={()=>void evaluate()}>ประเมินราคาจาก Server</button>
 {visibleQuote&&<div className="text-sm space-y-1" aria-live="polite"><p>กลุ่มที่ Server ยืนยัน: {visibleQuote.groupId?name(visibleQuote.groupId):"ทั่วไป"}</p><p>ราคาก่อนโปรโมชั่น {money(visibleQuote.subtotal)} · ลด {money(visibleQuote.discount)} · VAT {money(visibleQuote.vat)}</p><p className="font-bold">ยอดประเมิน {money(visibleQuote.total)}</p><p>เวลา Server {new Date(visibleQuote.asOf).toLocaleString("th-TH",{timeZone:"Asia/Bangkok"})} · ไม่ใช่ยอดชำระเงินจริง</p></div>}</div>
 {canConfigure&&saved&&<RwQuotationWorkspace rules={rules} cart={cart} mode={mode} customer={customer} promotionRevision={saved.revision} policyRef={policyRef} policyRevision={policyRevision} blocked={blocked||busy||dirty||uncertain}/>}
 {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
 </section>;
}
