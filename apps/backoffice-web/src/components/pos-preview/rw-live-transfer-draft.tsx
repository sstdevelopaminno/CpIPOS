"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {parseLiveTransferDraft} from "@/lib/retail-wholesale/live-transfer-draft";
type Data={warehouses:{id:string;code:string;name:string}[];transfers:{id:string;warehouse_id:string;status:string;rw_warehouse_transfer_lines:{sku:string;quantity:number;received:number}[]}[];limited:boolean;executionEnabled:false};
export function RwLiveTransferDraft({th}:{th:boolean}){
 const tr=(a:string,b:string)=>th?a:b;
 const [data,setData]=useState<Data|null>(null),[message,setMessage]=useState(""),[warehouse,setWarehouse]=useState(""),[lines,setLines]=useState([{sku:"",quantity:"1"}]),[busy,setBusy]=useState(false);
 const pending=useRef<{fingerprint:string;requestId:string}|null>(null),submitting=useRef(false);
 const refresh=useCallback(async()=>{const r=await fetch("/api/backoffice/rw-live-transfer",{cache:"no-store"});const j=await r.json();if(!r.ok||!j.data||j.data.executionEnabled!==false)throw new Error(j.error?.code??"RW_TRANSFER_UNAVAILABLE");setData(j.data as Data);},[]);
 useEffect(()=>{void refresh().catch(()=>setMessage("RW_TRANSFER_DRAFT_DISABLED"));},[refresh]);
 async function submit(e:React.FormEvent){e.preventDefault();if(submitting.current)return;submitting.current=true;setBusy(true);setMessage("");
 try{const base={action:"create_draft",warehouseId:warehouse,lines:lines.map(l=>({sku:l.sku.trim(),quantity:Number(l.quantity)}))};const fingerprint=JSON.stringify(base);
 if(pending.current?.fingerprint!==fingerprint)pending.current={fingerprint,requestId:crypto.randomUUID()};
 const input={...base,requestId:pending.current.requestId};parseLiveTransferDraft(input);
 const r=await fetch("/api/backoffice/rw-live-transfer",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});const j=await r.json();if(!r.ok||j.error)throw new Error(j.error?.code??"RW_TRANSFER_UNAVAILABLE");
 pending.current=null;setMessage(th?"บันทึกร่างแล้ว ไม่มีการตัดสต๊อก":"Draft saved; no stock movement");await refresh().catch(()=>setMessage("SAVED_REFRESH_FAILED"));
 }catch(e){setMessage(e instanceof Error?e.message:"RW_TRANSFER_UNAVAILABLE");}finally{submitting.current=false;setBusy(false);}}
 const field="min-h-10 rounded border px-3";
 return <section className="m-4 space-y-3 rounded-lg border bg-white p-4"><h3 className="font-bold">{tr("ใบขอเบิกสินค้าสาขาปัจจุบัน","Current branch transfer requisition")}</h3><p className="text-sm text-amber-800">{tr("สร้างร่างเท่านั้น ไม่จัดส่ง ไม่รับสินค้า ไม่ลงบัญชี","Draft only; no dispatch, receipt or GL posting")}</p>
 {message&&<p role="status" className="text-sm">{message}</p>}
 {data&&<><form onSubmit={submit}><fieldset disabled={busy} className="space-y-2"><label className="grid gap-1">{tr("คลังต้นทาง","Source warehouse")}<select className={field} required value={warehouse} onChange={e=>setWarehouse(e.target.value)}><option value="">—</option>{data.warehouses.map(w=><option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></label>
 {lines.map((l,i)=><div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2"><input aria-label="SKU" className={field+" min-w-0"} required maxLength={40} value={l.sku} onChange={e=>setLines(old=>old.map((x,j)=>j===i?{...x,sku:e.target.value}:x))}/><input aria-label={tr("จำนวน","Quantity")} className={field+" min-w-0"} required type="number" min={1} max={999999999} step={1} value={l.quantity} onChange={e=>setLines(old=>old.map((x,j)=>j===i?{...x,quantity:e.target.value}:x))}/><button type="button" disabled={lines.length===1} onClick={()=>setLines(old=>old.filter((_,j)=>j!==i))}>{tr("ลบ","Remove")}</button></div>)}
 <button type="button" className={field} disabled={lines.length>=100} onClick={()=>setLines(old=>[...old,{sku:"",quantity:"1"}])}>{tr("เพิ่มรายการ","Add line")}</button> <button className={field+" bg-blue-700 text-white"} type="submit">{tr("บันทึกร่าง","Save draft")}</button></fieldset></form>
 {data.limited&&<p>{tr("แสดงสูงสุด 100 รายการต่อประเภท","Showing up to 100 records per type")}</p>}
 <div className="space-y-2">{data.transfers.map(t=><div className="rounded border p-2" key={t.id}><strong>{t.id.slice(0,8)} · {t.status}</strong><p className="text-sm">{t.rw_warehouse_transfer_lines.map(l=>l.sku+" × "+l.quantity).join(", ")}</p></div>)}</div></>}
 </section>;
}
