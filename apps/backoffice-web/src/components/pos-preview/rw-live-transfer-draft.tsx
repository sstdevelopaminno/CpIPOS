"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {parseLiveTransferDraft} from "@/lib/retail-wholesale/live-transfer-draft";
import {parseLiveTransferExecution} from "@/lib/retail-wholesale/live-transfer-execution";
import {openWarehouseDocument} from "@/lib/retail-wholesale/warehouse-document-print";
type Data={branchId:string;warehouses:{id:string;code:string;name:string}[];transfers:{id:string;warehouse_id:string;status:string;created_at:string;canApprove:boolean;canDispatch:boolean;rw_warehouse_transfer_lines:{sku:string;quantity:number;received:number}[]}[];limited:boolean;executionEnabled:boolean};
export function RwLiveTransferDraft({th,onChanged}:{th:boolean;onChanged?:()=>void}){
 const tr=(a:string,b:string)=>th?a:b;
 const [data,setData]=useState<Data|null>(null),[message,setMessage]=useState(""),[warehouse,setWarehouse]=useState(""),[lines,setLines]=useState([{sku:"",quantity:"1"}]),[busy,setBusy]=useState(false),[retry,setRetry]=useState(false),[receive,setReceive]=useState<Record<string,string>>({});
 const pending=useRef<{endpoint:string;payload:Record<string,unknown>}|null>(null),submitting=useRef(false);
 const refresh=useCallback(async()=>{const r=await fetch("/api/backoffice/rw-live-transfer",{cache:"no-store"});const j=await r.json();if(!r.ok||!j.data||typeof j.data.branchId!=="string"||typeof j.data.executionEnabled!=="boolean"||!Array.isArray(j.data.transfers)||!Array.isArray(j.data.warehouses))throw Error(j.error?.code??"RW_TRANSFER_UNAVAILABLE");setData(j.data as Data);},[]);
 useEffect(()=>{void refresh().catch(()=>setMessage(tr("ไม่สามารถโหลดใบโอนได้","Unable to load transfers")));},[refresh,th]);
 async function send(base?:Record<string,unknown>){
  if(submitting.current)return;
  submitting.current=true;setBusy(true);setMessage("");
  try{
   if(!pending.current&&base){const payload={...base,requestId:crypto.randomUUID()};const draft=base.action==="create_draft";if(draft)parseLiveTransferDraft(payload);else parseLiveTransferExecution(payload);pending.current={endpoint:draft?"/api/backoffice/rw-live-transfer":"/api/backoffice/rw-live-transfer-execution",payload};}
   if(!pending.current)return;
   const r=await fetch(pending.current.endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(pending.current.payload)});
   const j=await r.json();
   if(!r.ok||j.error){if(r.status>=400&&r.status<500){pending.current=null;setRetry(false);}throw Error(j.error?.code??"RW_TRANSFER_UNAVAILABLE");}
   const action=pending.current.payload.action;pending.current=null;setRetry(false);
   if(action==="create_draft")setLines([{sku:"",quantity:"1"}]);if(action==="receive_line")setReceive({});
   setMessage(action==="create_draft"?tr("บันทึกร่างแล้ว","Draft saved"):tr("บันทึกรายการสำเร็จ","Transfer saved"));onChanged?.();
   await refresh().catch(()=>setMessage(tr("บันทึกแล้ว แต่ยังโหลดข้อมูลใหม่ไม่ได้","Saved; refresh failed")));
  }catch(e){setRetry(!!pending.current);setMessage(e instanceof Error?e.message:"RW_TRANSFER_UNAVAILABLE");}finally{submitting.current=false;setBusy(false);}
 }
 function submit(e:React.FormEvent){e.preventDefault();if(retry||busy)return;void send({action:"create_draft",warehouseId:warehouse,lines:lines.map(l=>({sku:l.sku.trim(),quantity:Number(l.quantity)}))});}
 function execute(base:Record<string,unknown>,label:string){if(!data?.executionEnabled||busy||retry||!window.confirm(label))return;void send(base);}
 const field="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900",primary="min-h-10 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white disabled:opacity-50";
 const labels:Record<string,string>={draft:tr("ร่าง","Draft"),approved:tr("อนุมัติแล้ว","Approved"),in_transit:tr("ระหว่างทาง","In transit"),partially_received:tr("รับบางส่วน","Partially received"),received:tr("รับครบแล้ว","Received")};
 function printTransfer(t:Data["transfers"][number]){
  if(!data)return;
  try{
   const source=data.warehouses.find(w=>w.id===t.warehouse_id);
   openWarehouseDocument({title:tr("ใบโอนสินค้า / สรุปตรวจรับ","Warehouse transfer / receipt summary"),identity:t.id,
    fields:[[tr("คลังต้นทาง","Source warehouse"),source?source.code+" · "+source.name:t.warehouse_id],[tr("รหัสสาขาปลายทาง","Destination branch ID"),data.branchId],[tr("สถานะ","Status"),labels[t.status]??t.status],[tr("วันที่สร้าง","Created at"),new Date(t.created_at).toLocaleString(th?"th-TH":"en-GB",{timeZone:"Asia/Bangkok"})],[tr("พิมพ์เมื่อ","Printed at"),new Date().toLocaleString(th?"th-TH":"en-GB",{timeZone:"Asia/Bangkok"})]],
    headers:[tr("ลำดับ","No."),"SKU",tr("จำนวนตามใบโอน","Transfer quantity"),tr("รับแล้ว","Received"),tr("คงรับ","Outstanding")],
    rows:t.rw_warehouse_transfer_lines.map((l,i)=>[String(i+1),l.sku,String(l.quantity),String(l.received),String(l.quantity-l.received)]),
    note:tr("สำเนาสถานะปัจจุบัน · ไม่ใช่คำสั่งตัดสต๊อกหรือหลักฐานการรับรายครั้ง","Current status snapshot · not a stock movement command or individual receipt."),printLabel:tr("พิมพ์","Print")});
  }catch{setMessage(tr("ไม่สามารถเปิดเอกสารพิมพ์ได้ กรุณาอนุญาตป๊อปอัป","Unable to open print document. Allow pop-ups."));}
 }
 return <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4"><header className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-extrabold">{tr("โอนสินค้าและตรวจรับสาขาปัจจุบัน","Transfer and receive at current branch")}</h3><p className="text-xs text-slate-600">{tr("ร่าง → อนุมัติ → จัดส่ง → ตรวจรับ","Draft → Approve → Dispatch → Receive")}</p></div><button type="button" disabled={busy||retry} className={field} onClick={()=>void refresh().catch(()=>setMessage(tr("โหลดข้อมูลไม่สำเร็จ","Refresh failed")))}>{tr("รีเฟรช","Refresh")}</button></header>
 {message&&<p role="status" className="rounded-lg border p-2 text-sm">{message}</p>}
 {retry&&<div className="rounded border p-3 text-sm"><p>{tr("ยังไม่ยืนยันผลรายการ กรุณาส่งคำสั่งเดิมซ้ำเท่านั้น","Outcome uncertain. Retry the identical command only.")}</p><button type="button" className={field} disabled={busy} onClick={()=>void send()}>{tr("ส่งคำสั่งเดิมซ้ำ","Retry same command")}</button></div>}
 {data&&<><div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900"><p>{tr("สาขาปลายทางคือสาขาที่เข้าสู่ระบบเท่านั้น","Destination is the current signed-in branch only")}</p><p className="font-mono text-xs break-all">{data.branchId}</p>{!data.executionEnabled&&<p className="mt-1">{tr("เปิดได้เฉพาะร่างใบโอน ยังไม่เปิดอนุมัติ จัดส่ง และตรวจรับ","Draft creation only; approval, dispatch and receipt are not enabled.")}</p>}</div><form onSubmit={submit} className="rounded-xl border p-3"><fieldset disabled={busy||retry} className="space-y-2"><legend className="font-bold">{tr("สร้างใบขอเบิกสินค้า","Create requisition")}</legend><label className="grid gap-1">{tr("คลังต้นทาง","Source warehouse")}<select className={field} required value={warehouse} onChange={e=>setWarehouse(e.target.value)}><option value="">—</option>{data.warehouses.map(w=><option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></label>
 {lines.map((l,i)=><div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2"><input aria-label="SKU" placeholder="SKU" className={field+" min-w-0"} required maxLength={40} value={l.sku} onChange={e=>setLines(old=>old.map((x,j)=>j===i?{...x,sku:e.target.value}:x))}/><input aria-label={tr("จำนวน","Quantity")} className={field+" min-w-0"} required type="number" min={1} max={999999999} step={1} value={l.quantity} onChange={e=>setLines(old=>old.map((x,j)=>j===i?{...x,quantity:e.target.value}:x))}/><button type="button" disabled={lines.length===1} onClick={()=>setLines(old=>old.filter((_,j)=>j!==i))}>{tr("ลบ","Remove")}</button></div>)}
 <button type="button" className={field} disabled={lines.length>=100} onClick={()=>setLines(old=>[...old,{sku:"",quantity:"1"}])}>{tr("เพิ่มรายการ","Add line")}</button> <button className={primary} type="submit">{tr("บันทึกร่าง","Save draft")}</button></fieldset></form>
 {data.limited&&<p className="text-xs">{tr("แสดงสูงสุด 100 รายการต่อประเภท","Showing up to 100 records per type")}</p>}
 <div className="space-y-2"><h4 className="font-bold">{tr("รายการใบโอน","Transfers")}</h4>{!data.transfers.length&&<p className="text-sm text-slate-600">{tr("ยังไม่มีใบโอน","No transfers")}</p>}{data.transfers.map(t=><article className="space-y-2 rounded-lg border p-3" key={t.id}><div className="flex flex-wrap items-center justify-between gap-2"><strong className="break-all">{t.id} · {labels[t.status]??t.status}</strong><div className="flex flex-wrap gap-2"><button type="button" className={field} onClick={()=>printTransfer(t)}>{tr("พิมพ์ใบโอน A4","Print transfer A4")}</button>{t.canApprove&&data.executionEnabled&&<button type="button" className={primary} disabled={busy||retry} onClick={()=>execute({action:"approve",transferId:t.id},tr("ยืนยันอนุมัติใบโอน?","Approve transfer?"))}>{tr("อนุมัติ","Approve")}</button>}{t.canDispatch&&data.executionEnabled&&<button type="button" className={primary} disabled={busy||retry} onClick={()=>execute({action:"dispatch",transferId:t.id},tr("ยืนยันจัดส่งและตัดสต๊อกคลัง?","Dispatch and deduct warehouse stock?"))}>{tr("จัดส่ง","Dispatch")}</button>}</div></div>
 {t.rw_warehouse_transfer_lines.map(l=>{const key=t.id+":"+l.sku,remaining=l.quantity-l.received,qty=Number(receive[key]??"1");return <div key={key} className="flex flex-wrap items-center gap-2 border-t pt-2 text-sm"><span className="flex-1">{l.sku} · {tr("รับแล้ว","Received")} {l.received}/{l.quantity}</span>{data.executionEnabled&&["in_transit","partially_received"].includes(t.status)&&remaining>0&&<form className="flex flex-wrap items-center gap-2" onSubmit={e=>{e.preventDefault();if(Number.isSafeInteger(qty)&&qty>0&&qty<=remaining)execute({action:"receive_line",transferId:t.id,sku:l.sku,quantity:qty},tr("ยืนยันรับสินค้าเข้าสต๊อกสาขา?","Confirm branch receipt?"));}}><input aria-label={tr("จำนวนรับ","Receipt quantity")} type="number" required min={1} max={remaining} step={1} disabled={busy||retry} value={receive[key]??"1"} onChange={e=>setReceive(old=>({...old,[key]:e.target.value}))} className={field+" w-24"}/><button className={primary} disabled={busy||retry} type="submit">{tr("ตรวจรับ","Receive")}</button></form>}</div>;})}
 </article>)}</div></>}
 </section>;
}
