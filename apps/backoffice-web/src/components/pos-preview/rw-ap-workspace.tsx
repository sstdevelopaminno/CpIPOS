"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {bahtToPositiveMinor} from "@/lib/retail-wholesale/procurement-command";
import {parseApCommand} from "@/lib/retail-wholesale/ap-command";
type Proposal={id:string;amount_minor:number;method:string;status:string};
type Invoice={id:string;invoice_no:string;order_no:string;supplier_name:string;due_date:string;net_minor:number;proposed_minor:number;overdue_days:number;proposals:Proposal[]};
type Data={asOf:string;orders:{id:string;order_no:string;supplier_name:string}[];receipts:{request_id:string;sku:string;quantity:number;cost_minor:number}[];invoices:Invoice[];matched_minor:number;proposed_minor:number;overdue_matched_minor:number};
const endpoint="/api/backoffice/rw-ap";
const field="min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const primary="rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50";
const money=(n:number)=>new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB"}).format(n/100);
export function RwApWorkspace({th}:{th:boolean}){
 const tr=(a:string,b:string)=>th?a:b;
 const [data,setData]=useState<Data|null>(null),[order,setOrder]=useState(""),[checked,setChecked]=useState<string[]>([]);
 const [invoiceNo,setInvoiceNo]=useState(""),[date,setDate]=useState(""),[due,setDue]=useState(""),[terms,setTerms]=useState<"cash"|"credit">("credit"),[evidence,setEvidence]=useState(""),[net,setNet]=useState("");
 const [invoice,setInvoice]=useState(""),[amount,setAmount]=useState(""),[method,setMethod]=useState<"cash"|"bank_transfer">("bank_transfer"),[payRef,setPayRef]=useState("");
 const [busy,setBusy]=useState(false),[retry,setRetry]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const pending=useRef<Record<string,unknown>|null>(null),locked=useRef(false);
 const refresh=useCallback(async(id:string,signal?:AbortSignal)=>{
  const res=await fetch(endpoint+(id?"?orderId="+encodeURIComponent(id):""),{cache:"no-store",signal});const json=await res.json();
  if(!res.ok||!json.data)throw new Error(json.error?.code??"AP_UNAVAILABLE");
  if(!signal?.aborted)setData(json.data as Data);
 },[]);
 useEffect(()=>{const c=new AbortController();void refresh(order,c.signal).catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:"AP_UNAVAILABLE");});return()=>c.abort();},[order,refresh]);
 async function send(payload?:Record<string,unknown>){
  if(locked.current)return;locked.current=true;setBusy(true);setError("");setNotice("");
  try{
   if(!pending.current&&payload){parseApCommand(payload);pending.current=payload;}if(!pending.current)return;
   const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(pending.current)});const json=await res.json();
   if(!res.ok||json.error){if(res.status>=400&&res.status<500)pending.current=null;throw new Error(json.error?.code??"AP_UNAVAILABLE");}
   const action=pending.current.action;pending.current=null;setRetry(false);
   if(action==="match_invoice"){setChecked([]);setInvoiceNo("");setEvidence("");setNet("");}
   else{setAmount("");setPayRef("");}
   setNotice(th?"ส่งเข้าคิวตรวจสอบ Finance แล้ว (ยังไม่ลงบัญชีหรือชำระเงิน)":"Queued for Finance review; no posting or payment");
   await refresh(order).catch(()=>setError(th?"บันทึกแล้ว แต่โหลดข้อมูลใหม่ไม่สำเร็จ":"Saved, but refresh failed"));
  }catch(e){setRetry(!!pending.current);setError(e instanceof Error?e.message:"AP_UNAVAILABLE");}finally{locked.current=false;setBusy(false);}
 }
 const selected=data?.invoices.find(i=>i.id===invoice);
 const receiptNet=(data?.receipts??[]).filter(r=>checked.includes(r.request_id)).reduce((sum,r)=>sum+r.cost_minor,0);
 function match(){try{void send({action:"match_invoice",requestId:crypto.randomUUID(),orderId:order,invoiceNo,invoiceDate:date,dueDate:terms==="cash"?date:due,terms,evidenceRef:evidence,receiptIds:checked,netMinor:bahtToPositiveMinor(net)});}catch(e){setError(e instanceof Error?e.message:"INVALID_AP_COMMAND");}}
 function propose(){try{void send({action:"propose_payment",requestId:crypto.randomUUID(),invoiceId:invoice,amountMinor:bahtToPositiveMinor(amount),method,evidenceRef:payRef});}catch(e){setError(e instanceof Error?e.message:"INVALID_AP_COMMAND");}}
 return <section className="space-y-4 border-t bg-slate-50 p-4" data-testid="rw-ap-uat">
  <header><h2 className="text-xl font-extrabold">{tr("ใบแจ้งหนี้ผู้จำหน่ายและเจ้าหนี้","Supplier invoices & AP")}</h2><p className="text-sm text-amber-800">{tr("UAT · เฉพาะบาท · ไม่ลง VAT/GL · ยอดรอตรวจสอบไม่ใช่หนี้บัญชีจริง","UAT · THB · no VAT/GL posting · review amounts are not posted liabilities")}</p></header>
  {error&&<p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}{notice&&<p role="status" className="rounded bg-emerald-50 p-3">{notice}</p>}
  {retry&&<button type="button" className={primary} disabled={busy} onClick={()=>void send()}>{tr("ส่งคำสั่งเดิมซ้ำ (ผลยังไม่ยืนยัน)","Retry identical command")}</button>}
  {data&&<fieldset disabled={busy||retry} className="space-y-4 disabled:opacity-60">
   <div className="grid gap-2 sm:grid-cols-3">{[[tr("ยอดจับคู่รอ Finance","Matched pending review"),data.matched_minor],[tr("ยอดเสนอชำระ","Proposed payments"),data.proposed_minor],[tr("ยอดเอกสารเลยกำหนด","Overdue matched documents"),data.overdue_matched_minor]].map(([label,value])=><div key={String(label)} className="rounded-xl border bg-white p-3 text-sm">{label}<strong className="block text-lg">{money(Number(value))}</strong></div>)}</div>
   <form className="space-y-3 rounded-xl border bg-white p-4" onSubmit={e=>{e.preventDefault();match();}}>
    <h3 className="font-bold">{tr("จับคู่ PO / GR / Invoice","Match PO / GR / Invoice")}</h3>
    <label className="grid gap-1 text-sm">{tr("ใบสั่งซื้อที่อนุมัติ","Approved PO")}<select className={field} required value={order} onChange={e=>{setOrder(e.target.value);setChecked([]);setData(old=>old?{...old,receipts:[]}:old);}}><option value="">—</option>{data.orders.map(o=><option key={o.id} value={o.id}>{o.order_no} · {o.supplier_name}</option>)}</select></label>
    <div className="max-h-56 space-y-2 overflow-auto">{data.receipts.map(r=><label className="flex items-center gap-2 text-sm" key={r.request_id}><input type="checkbox" checked={checked.includes(r.request_id)} onChange={e=>setChecked(old=>e.target.checked?[...old,r.request_id]:old.filter(id=>id!==r.request_id))}/>{r.sku} · {r.quantity} · {money(r.cost_minor)}</label>)}</div>
    <p className="font-bold">{tr("ยอด GR ที่เลือก","Selected GR total")}: {money(receiptNet)}</p>
    <div className="grid gap-2 sm:grid-cols-2">
    <label className="grid gap-1 text-sm">{tr("เลขที่ใบแจ้งหนี้","Invoice no.")}<input className={field} required maxLength={90} value={invoiceNo} onChange={e=>setInvoiceNo(e.target.value)}/></label>
    <label className="grid gap-1 text-sm">{tr("วันที่เอกสาร","Invoice date")}<input className={field} type="date" required value={date} onChange={e=>setDate(e.target.value)}/></label>
    <label className="grid gap-1 text-sm">{tr("เงื่อนไข","Terms")}<select className={field} value={terms} onChange={e=>setTerms(e.target.value as "cash"|"credit")}><option value="credit">{tr("ซื้อเชื่อ","Credit")}</option><option value="cash">{tr("ซื้อสด (ยังไม่ยืนยันจ่าย)","Cash terms (unverified)")}</option></select></label>
    {terms==="credit"&&<label className="grid gap-1 text-sm">{tr("ครบกำหนด","Due date")}<input className={field} type="date" required min={date} value={due} onChange={e=>setDue(e.target.value)}/></label>}
    <label className="grid gap-1 text-sm">{tr("ยอดสุทธิในเอกสาร (บาท)","Invoice net (THB)")}<input className={field} required inputMode="decimal" value={net} onChange={e=>setNet(e.target.value)}/></label>
    <label className="grid gap-1 text-sm">{tr("อ้างอิงหลักฐาน (ยังไม่ตรวจสอบ)","Evidence reference (unverified)")}<input className={field} required minLength={8} maxLength={120} value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>
    </div><button type="submit" className={primary} disabled={!checked.length}>{tr("จับคู่และส่ง Finance","Match & queue for Finance")}</button>
   </form>
   <div className="space-y-3 rounded-xl border bg-white p-4"><h3 className="font-bold">{tr("รายการรอตรวจสอบตามวันครบกำหนด","Review queue by due date")}</h3><p className="text-xs text-slate-500">{tr("ณ วันที่","As of")} {data.asOf} · {tr("ยอดเสนอจ่ายยังไม่หักยอดหนี้จริง","Proposals are not paid amounts")}</p>
    {data.invoices.map(i=><article key={i.id} className="rounded border p-3 text-sm"><strong>{i.invoice_no} · {i.supplier_name}</strong><p>{i.order_no} · {i.due_date} · {money(i.net_minor)} · {i.overdue_days>0?tr("เลยกำหนด","Overdue")+" "+i.overdue_days:tr("ยังไม่เลยกำหนด","Not overdue")}</p><p>{tr("เสนอชำระ","Proposed")}: {money(i.proposed_minor)} · {tr("ยังเสนอได้","Unreserved")}: {money(i.net_minor-i.proposed_minor)}</p><p className="text-amber-700">{tr("รอ Finance ตรวจสอบ","Pending Finance review")} · {i.proposals.length} {tr("รายการเสนอจ่าย","proposals")}</p></article>)}
   </div>
   <form className="space-y-3 rounded-xl border bg-white p-4" onSubmit={e=>{e.preventDefault();propose();}}><h3 className="font-bold">{tr("เสนอชำระเจ้าหนี้ (ไม่ใช่การจ่ายเงินจริง)","Propose AP payment (no actual payment)")}</h3>
    <label className="grid gap-1 text-sm">{tr("ใบแจ้งหนี้","Invoice")}<select className={field} required value={invoice} onChange={e=>setInvoice(e.target.value)}><option value="">—</option>{data.invoices.filter(i=>i.net_minor>i.proposed_minor).map(i=><option key={i.id} value={i.id}>{i.invoice_no} · {money(i.net_minor-i.proposed_minor)}</option>)}</select></label>
    <div className="grid gap-2 sm:grid-cols-3"><label className="grid gap-1 text-sm">{tr("ยอดเสนอจ่าย (บาท)","Amount (THB)")}<input className={field} required inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)}/></label><label className="grid gap-1 text-sm">{tr("วิธี","Method")}<select className={field} value={method} onChange={e=>setMethod(e.target.value as "cash"|"bank_transfer")}><option value="bank_transfer">{tr("โอน","Transfer")}</option><option value="cash">{tr("เงินสด","Cash")}</option></select></label><label className="grid gap-1 text-sm">{tr("เลขอ้างอิง","Reference")}<input className={field} required minLength={8} maxLength={120} value={payRef} onChange={e=>setPayRef(e.target.value)}/></label></div>
    <button type="submit" className={primary} disabled={!selected||selected.net_minor<=selected.proposed_minor}>{tr("ส่งข้อเสนอให้ Finance","Queue proposal")}</button>
   </form>
   <button type="button" className={field} onClick={()=>void refresh(order).catch(e=>setError(e instanceof Error?e.message:"AP_UNAVAILABLE"))}>{tr("รีเฟรชข้อมูล","Refresh")}</button>
   <p className="text-xs text-slate-500">{tr("UAT: PO และ GR แสดงสูงสุด 100 รายการ; เกิน 100 ใบแจ้งหนี้หรือ 500 ข้อเสนอจะไม่แสดงยอดรวม","UAT: 100 PO/GR selector rows; queue rejects more than 100 invoices or 500 proposals")}</p>
  </fieldset>}
 </section>;
}
