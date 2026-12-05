"use client";
import {useRef,useState} from "react";
import {parseExecutiveDashboard,RW_EXEC_AGING_KEYS} from "@/lib/retail-wholesale/executive-dashboard";
type Report=ReturnType<typeof parseExecutiveDashboard>;
const field="min-h-10 w-full rounded border border-slate-300 px-3 py-2 text-sm",button="min-h-10 rounded border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50";
const labels={current:"ยังไม่ครบกำหนด","1_30":"เกิน 1–30 วัน","31_60":"เกิน 31–60 วัน","61_90":"เกิน 61–90 วัน","91_plus":"เกิน 90 วัน"};
function money(v:string){const n=BigInt(v),a=n<0n?-n:n;return (n<0n?"−":"")+new Intl.NumberFormat("th-TH").format(a/100n)+"."+String(a%100n).padStart(2,"0")+" บาท";}
function margin(net:string,profit:string){const n=BigInt(net);if(n===0n)return "—";const v=BigInt(profit)*10000n/n,a=v<0n?-v:v;return (v<0n?"−":"")+String(a/100n)+"."+String(a%100n).padStart(2,"0")+"%";}
function bar(value:string,max:string){const n=BigInt(max);return n===0n?0:Number(BigInt(value)*10000n/n)/100;}
function Metric({label,value}:{label:string;value:string}){return <div className="min-w-0 rounded-lg border border-slate-200 p-3"><p className="text-xs text-slate-600">{label}</p><p className="mt-1 break-words text-lg font-semibold tabular-nums">{value}</p></div>;}
function Missing(){return <p className="text-sm text-amber-800" role="status">แหล่งข้อมูลยังไม่พร้อมหรือไม่ผ่านการตรวจสอบ · ไม่ใช้ยอดศูนย์แทน</p>;}
export function RwExecutiveDashboardWorkspace({blocked}:{blocked:boolean}){
 const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Bangkok",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
 const [from,setFrom]=useState(today.slice(0,8)+"01"),[to,setTo]=useState(today),[report,setReport]=useState<Report|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const running=useRef(false);
 async function load(){
  if(blocked||running.current)return;running.current=true;setBusy(true);setReport(null);setError("");
  try{const res=await fetch("/api/backoffice/rw-sales-preview?view=executive-dashboard&from="+encodeURIComponent(from)+"&to="+encodeURIComponent(to),{cache:"no-store",signal:AbortSignal.timeout(15000)});const j=await res.json();if(!res.ok||typeof j.data?.branchId!=="string")throw Error("RW_EXEC_UNAVAILABLE");setReport(parseExecutiveDashboard(j.data,j.data.branchId,from,to));}catch{setError("ไม่สามารถยืนยัน Dashboard จาก Server ได้");}finally{running.current=false;setBusy(false);}
 }
 const s=report?.sales,c=s?.current,ar=report?.ar,ap=report?.ap,wh=report?.warehouse;
 const maxDay=s?.daily.reduce((n,x)=>BigInt(x.netMinor)>n?BigInt(x.netMinor):n,0n).toString()??"0";
 return <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-sm">
 <header><h2 className="text-xl font-bold">Dashboard ผู้บริหาร · Retail / Wholesale</h2><p className="mt-1 text-amber-900">Disposable UAT · ไม่ใช่ข้อมูล Production หรือบัญชีที่รับรองแล้ว · Native POS ยังไม่รวม</p></header>
 <div className="grid gap-2 sm:grid-cols-2"><label>ยอดขายตั้งแต่<input type="date" className={field} value={from} disabled={blocked||busy} onChange={e=>{setFrom(e.target.value);setReport(null);}}/></label><label>ถึง<input type="date" className={field} value={to} disabled={blocked||busy} onChange={e=>{setTo(e.target.value);setReport(null);}}/></label></div>
 <button type="button" className={button} disabled={blocked||busy||!from||!to||from>to} onClick={()=>void load()}>{busy?"กำลังโหลด":"โหลดรายงานผู้บริหาร"}</button>
 {error&&<p role="alert">{error}</p>}
 {report&&<><p className="text-xs text-slate-600">ยอดขายเชื่อตามช่วง {from} – {to} · ลูกหนี้ เจ้าหนี้ และคลังเป็นยอดปัจจุบัน ไม่ใช่ยอดย้อนหลัง ณ วันที่สิ้นสุด · เรียกข้อมูลแต่ละแหล่งแยกกัน</p>
 <section className="space-y-2"><h3 className="font-bold">ยอดขายเชื่อและกำไร · สาขาปัจจุบัน</h3>{!c?<Missing/>:c.mismatchCount>0?<p role="alert">พบ COGS/GL Projection ไม่ตรงกัน {c.mismatchCount} รายการ · ระงับการแสดงยอดกำไร</p>:<><p>ใบแจ้งหนี้ {c.invoiceCount} รายการ · ส่งมอบที่ยังไม่ตั้งหนี้ {c.unrecognizedFulfillmentCount} รายการ (ไม่รวมรายได้)</p><div className="grid grid-cols-2 gap-2 lg:grid-cols-3"><Metric label="ยอดก่อนส่วนลด" value={money(c.grossMinor)}/><Metric label="ส่วนลด" value={money(c.discountMinor)}/><Metric label="รายได้ไม่รวม VAT" value={money(c.netMinor)}/><Metric label="ต้นทุนขาย" value={money(c.cogsMinor)}/><Metric label="กำไรขั้นต้น" value={money(c.profitMinor)}/><Metric label="Gross margin" value={margin(c.netMinor,c.profitMinor)}/></div>
 <details><summary className="cursor-pointer font-medium">ยอดขายรายวัน</summary>{s?.daily.length===0&&<p>ไม่มีใบแจ้งหนี้ในช่วงนี้</p>}{s?.daily.map(d=><div key={d.date} className="my-2"><p>{d.date} · {money(d.netMinor)} · กำไร {money(d.profitMinor)}</p><div className="h-2 rounded bg-slate-100"><div className="h-2 rounded bg-blue-600" style={{width:bar(d.netMinor,maxDay)+"%"}}/></div></div>)}</details>
 <details><summary className="cursor-pointer font-medium">กำไรแยกสินค้า · {c.products.length}/{c.productCount} รายการ</summary><div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left"><thead><tr><th>SKU</th><th>จำนวน</th><th>รายได้</th><th>ต้นทุน</th><th>กำไร</th><th>Margin</th></tr></thead><tbody>{c.products.map(p=><tr key={p.productId} className="border-t"><td>{p.sku}</td><td>{p.quantity}</td><td>{money(p.netMinor)}</td><td>{money(p.cogsMinor)}</td><td>{money(p.profitMinor)}</td><td>{margin(p.netMinor,p.profitMinor)}</td></tr>)}</tbody></table></div></details></>}</section>
 <section className="space-y-2"><h3 className="font-bold">เปรียบเทียบสาขาที่มีสิทธิ์ Owner · ขายเชื่อเท่านั้น</h3>{!s?<Missing/>:<div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left"><thead><tr><th>สาขา</th><th>ใบแจ้งหนี้</th><th>รายได้</th><th>กำไร</th><th>Margin</th></tr></thead><tbody>{s.branches.map(b=><tr key={b.branchId} className="border-t"><td>{b.name}{b.branchId===report.branchId?" (ปัจจุบัน)":""}</td><td>{b.invoiceCount}</td>{b.mismatchCount>0?<td colSpan={3}>ข้อมูลไม่ตรงกัน · ระงับยอด</td>:<><td>{money(b.netMinor)}</td><td>{money(b.profitMinor)}</td><td>{margin(b.netMinor,b.profitMinor)}</td></>}</tr>)}</tbody></table></div>}</section>
 <section className="grid gap-3 lg:grid-cols-2">
 <div className="space-y-2 rounded border p-3"><h3 className="font-bold">ลูกหนี้ · AR Aging</h3>{!ar?<Missing/>:<><p className="text-xs">ณ {ar.asOf} · สาขาปัจจุบัน</p><Metric label="ลูกหนี้ค้างชำระ" value={money(ar.outstandingMinor)}/><p>เปิดค้าง {ar.openCount} เอกสาร</p>{RW_EXEC_AGING_KEYS.map(k=><p key={k} className="flex justify-between gap-2"><span>{labels[k]}</span><span>{money(ar.buckets[k].amountMinor)}</span></p>)}</>}</div>
 <div className="space-y-2 rounded border p-3"><h3 className="font-bold">เจ้าหนี้ · AP Aging</h3>{!ap?<Missing/>:<><p className="text-xs">ณ {ap.asOf} · สาขาปัจจุบัน</p><Metric label="เจ้าหนี้ลงบัญชีคงค้าง" value={money(ap.postedOutstandingMinor)}/>{RW_EXEC_AGING_KEYS.map(k=><p key={k} className="flex justify-between gap-2"><span>{labels[k]}</span><span>{money(ap.aging[k])}</span></p>)}<p>รอตั้งหนี้ {money(ap.pendingInvoiceMinor)}</p><p>เสนอจ่ายรอลงบัญชี {money(ap.pendingPaymentMinor)}</p></>}</div>
 </section>
 <section className="space-y-2"><h3 className="font-bold">คลังสินค้า · ขอบเขต Tenant (ไม่ใช่ยอดรวมสต๊อกสาขา)</h3>{!wh?<Missing/>:<><div className="grid gap-2 sm:grid-cols-2"><Metric label="มูลค่าทุนในคลัง" value={money(wh.carryingMinor)}/><Metric label="มูลค่าสินค้าระหว่างทาง" value={money(wh.transitMinor)}/><Metric label="จำนวนคลัง" value={String(wh.warehouseCount)}/><Metric label="จำนวนชิ้นรวมในคลัง" value={wh.quantity}/></div>{wh.warehouses.map(w=><p key={w.id}>{w.code} · {w.name} · {w.quantity} ชิ้น · {money(w.carrying_minor)}{w.active?"":" (ปิดใช้งาน)"}</p>)}</>}</section>
 <p className="text-xs text-amber-900">Native POS: ยังไม่มีแหล่งข้อมูลที่ผ่านการเชื่อมและตรวจสอบในรายงานนี้ · ไม่แสดงยอดขายรวมทุกช่องทาง</p>
 </>}
 </section>;
}
