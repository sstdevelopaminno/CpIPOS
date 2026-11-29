"use client";
import {useCallback,useEffect,useRef,useState} from "react";
type Branch={id:string;name:string};
type Account={id:string;code:string;name:string;type:string};
type Invoice={id:string;invoice_no:string;supplier_name:string;net_minor:number;due_date:string;receipt_links:{receipt_request_id:string;net_minor:number}[];proposals:{id:string;amount_minor:number;method:string}[]};
type Report={asOf:string;queue:{invoices:Invoice[]};mapping:Record<string,unknown>|null;reviews:{event_kind:string;source_id:string}[];posted_count:number;reconciliation_errors:number;aging:{id:string;invoice_no:string;due_date:string;outstanding_minor:number;days_overdue:number}[];outstanding_minor:number;overdue_minor:number};
const endpoint="/api/finance/accounting";
const field="rounded-lg border border-slate-300 bg-white p-2 text-sm";
const primary="rounded-lg bg-blue-700 px-4 py-2 font-bold text-white disabled:opacity-50";
const money=(n:number)=>new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB"}).format(n/100);
export function RwApFinanceWorkspace({branches}:{branches:Branch[]}){
 const [branch,setBranch]=useState(branches[0]?.id??""),[report,setReport]=useState<Report|null>(null),[accounts,setAccounts]=useState<Account[]>([]);
 const [mapping,setMapping]=useState<Record<string,string>>({inventoryId:"",grniId:"",apId:"",cashId:"",bankId:""});
 const [kind,setKind]=useState<"receipt"|"invoice"|"payment">("invoice"),[source,setSource]=useState(""),[note,setNote]=useState(""),[noVat,setNoVat]=useState(false);
 const [error,setError]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 const locked=useRef(false);
 const get=useCallback(async(view:string,signal?:AbortSignal)=>{
  const res=await fetch(endpoint+"?view="+view+"&branchId="+encodeURIComponent(branch),{cache:"no-store",signal});const json=await res.json();
  if(!res.ok||!json.data)throw new Error(json.error?.code??"FINANCE_UNAVAILABLE");return json.data;
 },[branch]);
 const refresh=useCallback(async(signal?:AbortSignal)=>{
  const [r,a]=await Promise.all([get("rw_ap_finance",signal),get("accounts",signal)]);
  if(!signal?.aborted){setReport(r as Report);setAccounts((Array.isArray(a)?a:a.accounts??[]) as Account[]);}
 },[get]);
 useEffect(()=>{if(!branch)return;const ctrl=new AbortController();void refresh(ctrl.signal).catch(e=>{if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:"FINANCE_UNAVAILABLE");});return()=>ctrl.abort();},[branch,refresh]);
 async function send(body:Record<string,unknown>){
  if(locked.current)return;locked.current=true;setBusy(true);setError("");setNotice("");
  try{
   const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...body,branchId:branch})});const j=await res.json();
   if(!res.ok||j.error)throw new Error(j.error?.code??"FINANCE_UNAVAILABLE");setNotice("บันทึกการตั้งค่า/ผลตรวจสอบ UAT แล้ว — ไม่ลงบัญชีจริง");await refresh();
  }catch(e){setError(e instanceof Error?e.message:"FINANCE_UNAVAILABLE");}finally{locked.current=false;setBusy(false);}
 }
 const sources=(report?.queue.invoices??[]).flatMap(i=>kind==="invoice"?[{id:i.id,label:i.invoice_no+" · "+money(i.net_minor)}]:kind==="receipt"?i.receipt_links.map(r=>({id:r.receipt_request_id,label:i.invoice_no+" · GR "+r.receipt_request_id.slice(0,8)+" · "+money(r.net_minor)})):i.proposals.map(p=>({id:p.id,label:i.invoice_no+" · "+p.method+" · "+money(p.amount_minor)}))).filter(s=>!report?.reviews.some(r=>r.event_kind===kind&&r.source_id===s.id));
 return <section className="space-y-4 rounded-xl border bg-slate-50 p-4">
  <h2 className="text-xl font-bold">CUSTOM RW · Finance / AP</h2><p className="text-sm text-amber-800">UAT เท่านั้น · ตรวจสอบเอกสารและผังบัญชี · ไม่มีคำสั่งลง GL หรือจ่ายเงินจริงผ่าน UI · ไม่รับรอง VAT</p>
  {error&&<p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}{notice&&<p role="status">{notice}</p>}
  <label className="grid gap-1 text-sm">สาขา<select className={field} value={branch} disabled={busy} onChange={e=>{setReport(null);setSource("");setNote("");setNoVat(false);setMapping({inventoryId:"",grniId:"",apId:"",cashId:"",bankId:""});setBranch(e.target.value);}}>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
  {report&&<fieldset disabled={busy} className="space-y-4">
   <form className="space-y-3 rounded-xl border bg-white p-4" onSubmit={e=>{e.preventDefault();void send({action:"rw_ap_configure",...mapping});}}>
    <h3 className="font-bold">ผังบัญชี RW</h3>{report.mapping?<p>ตั้งค่าผังบัญชีแล้ว · ไม่อนุญาตเปลี่ยนย้อนหลังใน Candidate</p>:<><div className="grid gap-2 sm:grid-cols-2">{[["inventoryId","สินค้าคงเหลือ","asset"],["grniId","GRNI","liability"],["apId","เจ้าหนี้การค้า","liability"],["cashId","เงินสด","asset"],["bankId","ธนาคาร","asset"]].map(([key,label,type])=><label className="grid gap-1 text-sm" key={key}>{label}<select className={field} required value={mapping[key]} onChange={e=>setMapping(old=>({...old,[key]:e.target.value}))}><option value="">เลือกบัญชีจริงใน UAT</option>{accounts.filter(a=>a.type===type).map(a=><option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</select></label>)}</div><button className={primary} type="submit">บันทึก Mapping</button></>}
   </form>
   <form className="space-y-3 rounded-xl border bg-white p-4" onSubmit={e=>{e.preventDefault();void send({action:"rw_ap_approve",kind,sourceId:source,note,taxDisposition:"no_vat_candidate"});}}>
    <h3 className="font-bold">อนุมัติผลตรวจสอบเอกสาร (ไม่ลงบัญชี)</h3><label className="grid gap-1 text-sm">ประเภท<select className={field} value={kind} onChange={e=>{setKind(e.target.value as typeof kind);setSource("");setNoVat(false);}}><option value="receipt">GR</option><option value="invoice">Supplier Invoice</option><option value="payment">Payment proposal</option></select></label>
    <label className="grid gap-1 text-sm">เอกสาร<select className={field} required value={source} onChange={e=>setSource(e.target.value)}><option value="">เลือกเอกสาร</option>{sources.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
    <label className="grid gap-1 text-sm">บันทึกหลักฐานที่ตรวจสอบ (ข้อมูลจำลอง)<textarea className={field} required minLength={12} maxLength={500} value={note} onChange={e=>setNote(e.target.value)}/></label>
    <label className="flex gap-2 text-sm"><input type="checkbox" required checked={noVat} onChange={e=>setNoVat(e.target.checked)}/>รับทราบว่าเป็นเอกสารทดสอบที่ยังไม่ลง VAT และไม่ยืนยันการโอนเงินจริง</label>
    <button type="submit" className={primary} disabled={!source||!noVat}>บันทึกผลตรวจสอบ</button>
   </form>
   <div className="rounded-xl border bg-white p-4"><h3 className="font-bold">AP Aging / GL Reconciliation</h3><p className="text-sm">แสดงเฉพาะรายการที่เชื่อมสมุดบัญชีแล้ว ณ {report.asOf} · คิวรอตรวจสอบไม่ใช่หนี้จริง</p>{report.posted_count===0?<p className="text-amber-700">ยังไม่มีรายการ GL ที่เชื่อมโยง — ไม่ใช่หลักฐานว่าหนี้เป็นศูนย์</p>:<><p>ยอดค้าง {money(report.outstanding_minor)} · เลยกำหนด {money(report.overdue_minor)}</p>{report.aging.map(a=><p key={a.id}>{a.invoice_no} · {a.due_date} · {money(a.outstanding_minor)} · {a.days_overdue} วัน</p>)}</>}<p>รายการ GL ที่เชื่อม {report.posted_count} · รายการผิดสมดุล/ไม่ตรง {report.reconciliation_errors}</p></div>
  </fieldset>}
 </section>;
}
