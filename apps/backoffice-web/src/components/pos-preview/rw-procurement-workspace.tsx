"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {bahtToPositiveMinor,parseProcurementCommand} from "@/lib/retail-wholesale/procurement-command";
import {parseLivePurchasingCommand} from "@/lib/retail-wholesale/live-purchasing-command";
import {openWarehouseDocument} from "@/lib/retail-wholesale/warehouse-document-print";
import {RwReceiptHistory} from "@/components/pos-preview/rw-receipt-history";
type Supplier={id:string;code:string;name:string};
type Line={id:string;sku:string;quantity:number;net_minor:number;received_quantity:number|null};
type Order={id:string;order_no:string;supplier_name:string;warehouse_id:string;status:string;net_minor:number;canApprove:boolean;lines:Line[]};
type Data={owner:boolean;masterEnabled?:boolean;purchasingEnabled?:boolean;receiptEnabled?:boolean;branchId:string;page:number;hasNext:boolean;suppliers:Supplier[];warehouses:Supplier[];skus:{warehouse_id:string;sku:string}[];orders:Order[]};
type DraftLine={sku:string;quantity:string;price:string};
const field="min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const primary="rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50";
const money=(v:number)=>new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB"}).format(v/100);
const blank=():DraftLine=>({sku:"",quantity:"1",price:""});
export function RwProcurementWorkspace({th,live=false,mode="all",onChanged}:{th:boolean;live?:boolean;mode?:"all"|"master"|"purchase"|"receive";onChanged?:()=>void}){
 const endpoint=live?"/api/backoffice/rw-live-purchasing":"/api/backoffice/rw-procurement";
 const [warehouseCode,setWarehouseCode]=useState(""),[warehouseName,setWarehouseName]=useState(""),[skuWarehouse,setSkuWarehouse]=useState(""),[sku,setSku]=useState("");
 const tr=(a:string,b:string)=>th?a:b;
 const [data,setData]=useState<Data|null>(null),[page,setPage]=useState(0),[busy,setBusy]=useState(false);
 const [receiptRevision,setReceiptRevision]=useState(0);
 const [error,setError]=useState(""),[notice,setNotice]=useState("");
 const [code,setCode]=useState(""),[name,setName]=useState(""),[orderNo,setOrderNo]=useState(""),[supplier,setSupplier]=useState(""),[warehouse,setWarehouse]=useState("");
 const [lines,setLines]=useState<DraftLine[]>([blank()]);
 const [quantities,setQuantities]=useState<Record<string,string>>({}),[evidence,setEvidence]=useState<Record<string,string>>({});
 const pending=useRef<Record<string,unknown>|null>(null),locked=useRef(false);
 const [retry,setRetry]=useState(false);
 const refresh=useCallback(async(p:number,signal?:AbortSignal)=>{
  const res=await fetch(endpoint+"?page="+p,{cache:"no-store",signal});const json=await res.json();
  if(!res.ok||!json.data)throw new Error(json.error?.code??"PROCUREMENT_UNAVAILABLE");
  if(!signal?.aborted)setData(json.data as Data);
 },[endpoint]);
 useEffect(()=>{const ctrl=new AbortController();void refresh(page,ctrl.signal).catch(e=>{if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:"PROCUREMENT_UNAVAILABLE");});return()=>ctrl.abort();},[page,refresh]);
 async function send(payload?:Record<string,unknown>){
  if(locked.current)return;locked.current=true;setBusy(true);setError("");setNotice("");
  try{
   if(!pending.current&&payload){if(live)parseLivePurchasingCommand(payload);else parseProcurementCommand(payload);pending.current=payload;}
   if(!pending.current)return;
   const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(pending.current)});
   const json=await res.json();
   if(!res.ok||json.error){
    if(res.status>=400&&res.status<500){pending.current=null;setRetry(false);}
    throw new Error(json.error?.code??"PROCUREMENT_UNAVAILABLE");
   }
   const action=pending.current.action;pending.current=null;setRetry(false);
   if(action==="create_supplier"){setCode("");setName("");}
   if(action==="create_order"){setOrderNo("");setLines([blank()]);}
   if(action==="receive_line"){setQuantities({});setEvidence({});setReceiptRevision(v=>v+1);}
   if(action==="create_warehouse"){setWarehouseCode("");setWarehouseName("");}
   if(action==="register_sku")setSku("");
   setNotice(live?(th?"บันทึกข้อมูลจริงสำเร็จ":"Saved live record"):(th?"บันทึกสำเร็จ (UAT)":"Saved (UAT)"));
   onChanged?.();
   await refresh(page).catch(()=>setError(th?"บันทึกแล้ว แต่โหลดข้อมูลใหม่ไม่สำเร็จ":"Saved, but refresh failed"));
  }catch(e){setRetry(!!pending.current);setError(e instanceof Error?e.message:"PROCUREMENT_UNAVAILABLE");}
  finally{locked.current=false;setBusy(false);}
 }
 const disabled=busy||retry;
 function updateLine(i:number,patch:Partial<DraftLine>){setLines(old=>old.map((l,j)=>j===i?{...l,...patch}:l));}
 function createOrder(){
  try{void send({action:"create_order",requestId:crypto.randomUUID(),orderNo,supplierId:supplier,warehouseId:warehouse,lines:lines.map(l=>({sku:l.sku,quantity:Number(l.quantity),unit_net_minor:bahtToPositiveMinor(l.price)}))});}
  catch(e){setError(e instanceof Error?e.message:"INVALID_PROCUREMENT_COMMAND");}
 }
 function printOrder(o:Order,receiptSummary=false){
  if(!data)return;
  try{
   const warehouseLabel=data.warehouses.find(w=>w.id===o.warehouse_id);
   openWarehouseDocument({
    title:receiptSummary?tr("สรุปการรับสินค้าตามใบสั่งซื้อ","PO goods receipt summary"):tr("ใบสั่งซื้อ · สำเนาจากระบบ","Purchase order · system copy"),
    identity:o.order_no+" · "+o.id,
    fields:[[tr("ซัพพลายเออร์","Supplier"),o.supplier_name],[tr("คลังปลายทาง","Warehouse"),warehouseLabel?warehouseLabel.code+" · "+warehouseLabel.name:o.warehouse_id],[tr("รหัสสาขา","Branch ID"),data.branchId],[tr("สถานะ PO","PO status"),o.status==="approved"?tr("อนุมัติแล้ว","Approved"):o.status],[tr("พิมพ์เมื่อ","Printed at"),new Date().toLocaleString(th?"th-TH":"en-GB",{timeZone:"Asia/Bangkok"})],[tr("ยอดสุทธิก่อนภาษี","Net before VAT"),money(o.net_minor)]],
    headers:[tr("ลำดับ","No."),"SKU",tr("จำนวนสั่ง","Ordered"),tr("รับแล้ว","Received"),tr("คงรับ","Outstanding"),tr("สุทธิก่อน VAT","Net before VAT")],
    rows:o.lines.map((l,i)=>[String(i+1),l.sku,String(l.quantity),l.received_quantity===null?"—":String(l.received_quantity),l.received_quantity===null?"—":String(l.quantity-l.received_quantity),money(l.net_minor)]),
    note:(live?"":"UAT · ")+(receiptSummary?tr("สรุปยอดรับสะสม ไม่ใช่ใบรับสินค้า GRN รายครั้งหรือใบกำกับภาษี","Cumulative receipt summary, not an individual GRN or tax invoice."):tr("สำเนาข้อมูล PO ตามสถานะปัจจุบัน ไม่ใช่หลักฐานชำระเงินหรือใบกำกับภาษี","Current PO status copy; not proof of payment or a tax invoice.")),printLabel:tr("พิมพ์","Print")
   });
  }catch{setError(tr("ไม่สามารถเปิดเอกสารพิมพ์ได้ กรุณาอนุญาตป๊อปอัป","Unable to open print document. Allow pop-ups."));}
 }
 return <section className="space-y-4 border-t border-slate-200 bg-slate-50 p-4" data-testid={live?"rw-procurement-live":"rw-procurement-uat"}>
  <header><h2 className="text-xl font-extrabold text-slate-900">{tr("จัดซื้อและซัพพลายเออร์","Purchasing & suppliers")}</h2>
   <p className="text-sm text-amber-800">{live?tr("ข้อมูลจริง · สาขาที่เข้าสู่ระบบ · บาท (THB) · ยังไม่ลงบัญชี","Live records · signed-in branch · THB · no GL posting"):tr("UAT เท่านั้น · สาขาที่เข้าสู่ระบบ · บาท (THB) · ไม่ลงบัญชีจริง","UAT only · signed-in branch · THB · no GL posting")}</p></header>
  {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
  {notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
  {retry&&<div className="rounded-lg bg-amber-50 p-3 text-sm"><p>{tr("ยังยืนยันผลไม่ได้ ให้ส่งคำสั่งเดิมซ้ำโดยไม่เปลี่ยนข้อมูล","Outcome uncertain. Retry the identical command without changing data.")}</p><button type="button" className={primary} disabled={busy} onClick={()=>void send()}>{tr("ส่งคำสั่งเดิมซ้ำ","Retry same command")}</button></div>}
  {!data&&!error&&<p>{tr("กำลังโหลด","Loading")}</p>}
  {data&&<>
  <fieldset disabled={disabled} className="space-y-4 disabled:opacity-60">
   {(mode==="all"||mode==="master")&&live&&data.masterEnabled&&<div className="space-y-3 rounded-xl border bg-white p-4">
    <h3 className="font-bold">{tr("ทะเบียนคลังสินค้าและ SKU","Warehouse and SKU registry")}</h3>
    <form className="grid gap-2 sm:grid-cols-3" onSubmit={e=>{e.preventDefault();void send({action:"create_warehouse",requestId:crypto.randomUUID(),code:warehouseCode,name:warehouseName});}}>
     <label className="grid gap-1 text-sm">{tr("รหัสคลัง","Warehouse code")}<input className={field} required maxLength={40} value={warehouseCode} onChange={e=>setWarehouseCode(e.target.value)}/></label>
     <label className="grid gap-1 text-sm">{tr("ชื่อคลัง","Warehouse name")}<input className={field} required maxLength={120} value={warehouseName} onChange={e=>setWarehouseName(e.target.value)}/></label>
     <button className={primary} type="submit">{tr("สร้างคลัง","Create warehouse")}</button>
    </form>
    <form className="grid gap-2 sm:grid-cols-3" onSubmit={e=>{e.preventDefault();void send({action:"register_sku",warehouseId:skuWarehouse,code:sku});}}>
     <label className="grid gap-1 text-sm">{tr("คลัง","Warehouse")}<select className={field} required value={skuWarehouse} onChange={e=>setSkuWarehouse(e.target.value)}><option value="">—</option>{data.warehouses.map(w=><option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></label>
     <label className="grid gap-1 text-sm">SKU<input className={field} required maxLength={40} value={sku} onChange={e=>setSku(e.target.value)}/></label>
     <button className={primary} type="submit">{tr("ลงทะเบียน SKU (ยอดเริ่มต้น 0)","Register SKU (zero opening balance)")}</button>
    </form>
   </div>}
   {(mode==="all"||mode==="purchase"||mode==="master")&&<div className="rounded-xl border bg-white p-4"><h3 className="mb-3 font-bold">{tr("ซัพพลายเออร์","Suppliers")}</h3>
    <ul className="mb-3 max-h-40 space-y-1 overflow-auto text-sm">{data.suppliers.map(s=><li key={s.id}>{s.code} · {s.name}</li>)}</ul>
    {data.owner&&(!live||data.masterEnabled)&&<form className="grid gap-2 sm:grid-cols-3" onSubmit={e=>{e.preventDefault();void send({action:"create_supplier",requestId:crypto.randomUUID(),code,name});}}>
     <label className="grid gap-1 text-sm">{tr("รหัส","Code")}<input className={field} required maxLength={40} value={code} onChange={e=>setCode(e.target.value)}/></label>
     <label className="grid gap-1 text-sm">{tr("ชื่อผู้จำหน่าย","Supplier name")}<input className={field} required maxLength={200} value={name} onChange={e=>setName(e.target.value)}/></label>
     <button className={primary} type="submit">{tr("เพิ่มซัพพลายเออร์","Add supplier")}</button>
    </form>}
   </div>}
   {(mode==="all"||mode==="purchase")&&(!live||data.purchasingEnabled)&&<form className="space-y-3 rounded-xl border bg-white p-4" onSubmit={e=>{e.preventDefault();createOrder();}}>
    <h3 className="font-bold">{tr("สร้างใบสั่งซื้อ (ร่าง)","Create purchase order (draft)")}</h3>
    <div className="grid gap-2 sm:grid-cols-3">
     <label className="grid gap-1 text-sm">{tr("เลขที่ PO","PO number")}<input className={field} required maxLength={90} value={orderNo} onChange={e=>setOrderNo(e.target.value)}/></label>
     <label className="grid gap-1 text-sm">{tr("ซัพพลายเออร์","Supplier")}<select className={field} required value={supplier} onChange={e=>setSupplier(e.target.value)}><option value="">—</option>{data.suppliers.map(s=><option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}</select></label>
     <label className="grid gap-1 text-sm">{tr("คลังปลายทาง","Warehouse")}<select className={field} required value={warehouse} onChange={e=>{setWarehouse(e.target.value);setLines([blank()]);}}><option value="">—</option>{data.warehouses.map(w=><option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></label>
    </div>
    {lines.map((l,i)=><div key={i} className="grid gap-2 rounded-lg border p-2 sm:grid-cols-4">
     <label className="grid gap-1 text-sm">SKU<select className={field} required value={l.sku} onChange={e=>updateLine(i,{sku:e.target.value})}><option value="">—</option>{data.skus.filter(s=>s.warehouse_id===warehouse).map(s=><option key={s.sku} value={s.sku}>{s.sku}</option>)}</select></label>
     <label className="grid gap-1 text-sm">{tr("จำนวน","Quantity")}<input className={field} required type="number" min="1" step="1" value={l.quantity} onChange={e=>updateLine(i,{quantity:e.target.value})}/></label>
     <label className="grid gap-1 text-sm">{tr("ต้นทุนสุทธิต่อหน่วย (บาท)","Net unit cost (THB)")}<input className={field} required inputMode="decimal" value={l.price} onChange={e=>updateLine(i,{price:e.target.value})}/></label>
     <button type="button" className={field} disabled={lines.length===1} onClick={()=>setLines(old=>old.filter((_,j)=>j!==i))}>{tr("ลบรายการ","Remove")}</button>
    </div>)}
    <div className="flex flex-wrap gap-2"><button type="button" className={field} disabled={lines.length>=100} onClick={()=>setLines(old=>[...old,blank()])}>{tr("เพิ่มสินค้า","Add line")}</button><button type="submit" className={primary}>{tr("บันทึกร่าง PO","Save draft PO")}</button></div>
    <p className="text-xs text-slate-500">{tr("เจ้าของคนอื่นต้องอนุมัติ · ราคาก่อน VAT · ยังไม่รับสินค้า","Independent owner approval · net of VAT · no stock receipt yet")}</p>
   </form>}
   {mode!=="master"&&<div className="space-y-3 rounded-xl border bg-white p-4"><h3 className="font-bold">{tr("ใบสั่งซื้อสาขาปัจจุบัน","Current branch purchase orders")}</h3>
    {!data.orders.length&&<p className="text-sm text-slate-500">{tr("ยังไม่มีใบสั่งซื้อ","No purchase orders")}</p>}
    {data.orders.map(o=><article key={o.id} className="space-y-2 rounded-lg border p-3">
     <div className="flex flex-wrap items-center justify-between gap-2"><strong>{o.order_no} · {o.supplier_name}</strong><span>{money(o.net_minor)} · {o.status==="approved"?tr("อนุมัติแล้ว","Approved"):tr("ร่าง","Draft")}</span></div>
     <div className="flex flex-wrap gap-2"><button type="button" className={field} onClick={()=>printOrder(o)}>{tr("พิมพ์ใบสั่งซื้อ A4","Print PO A4")}</button><button type="button" className={field} onClick={()=>printOrder(o,true)}>{tr("พิมพ์สรุปรับสินค้า","Print receipt summary")}</button></div>
     {mode!=="receive"&&o.canApprove&&<button type="button" className={primary} onClick={()=>void send({action:"approve_order",orderId:o.id})}>{tr("อนุมัติใบสั่งซื้อ","Approve PO")}</button>}
     {o.lines.map(l=><div className="flex flex-wrap items-center gap-2 border-t pt-2 text-sm" key={l.id}>
      <span className="min-w-40 flex-1">{l.sku} · {l.received_quantity??"—"}/{l.quantity} · {money(l.net_minor)}</span>
      {(mode==="all"||mode==="receive")&&(!live||data.receiptEnabled)&&data.owner&&o.status==="approved"&&l.received_quantity!==null&&l.received_quantity<l.quantity&&<form className="flex flex-wrap items-center gap-2" onSubmit={e=>{e.preventDefault();void send({action:"receive_line",requestId:crypto.randomUUID(),orderId:o.id,lineId:l.id,quantity:Number(quantities[l.id]??"1"),...(live?{evidenceRef:evidence[l.id]??""}:{})});}}>
       <label className="flex items-center gap-1">{tr("รับ","Receive")}<input className={field+" w-24"} required type="number" min="1" max={l.quantity-l.received_quantity} step="1" value={quantities[l.id]??"1"} onChange={e=>setQuantities(old=>({...old,[l.id]:e.target.value}))}/></label>
       {live&&<label className="grid gap-1">{tr("เลขอ้างอิงใบส่งสินค้า/หลักฐาน","Delivery evidence reference")}<input className={field} required minLength={8} maxLength={120} value={evidence[l.id]??""} onChange={e=>setEvidence(old=>({...old,[l.id]:e.target.value}))}/></label>}
       <button className={primary} type="submit">{tr("รับเข้าคลัง","Receive to warehouse")}</button>
      </form>}
     </div>)}
     {live&&<RwReceiptHistory orderId={o.id} th={th} revision={receiptRevision}/>}
    </article>)}
    <div className="flex flex-wrap gap-2"><button type="button" className={field} disabled={page===0} onClick={()=>setPage(p=>p-1)}>{tr("ก่อนหน้า","Previous")}</button><button type="button" className={field} disabled={!data.hasNext||page!==data.page} onClick={()=>setPage(p=>p+1)}>{tr("ถัดไป","Next")}</button><button type="button" className={field} onClick={()=>void refresh(page).catch(e=>setError(e instanceof Error?e.message:"PROCUREMENT_UNAVAILABLE"))}>{tr("รีเฟรช","Refresh")}</button></div>
    <p className="text-xs text-slate-500">{tr("แสดง PO ทีละ 10 ฉบับ · รายชื่อผู้จำหน่าย/คลังไม่เกิน 100 และ SKU 500 รายการ","10 POs per page · limits: 100 suppliers/warehouses, 500 SKUs")}</p>
   </div>}
  </fieldset></>}
 </section>;
}
