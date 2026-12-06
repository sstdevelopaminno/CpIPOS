"use client";
import {useEffect,useState} from "react";
import {openWarehouseDocument} from "@/lib/retail-wholesale/warehouse-document-print";
type Receipt={requestId:string;lineId:string;actorId:string;sku:string;quantity:number;costMinor:number;evidenceRef:string;createdAt:string};
type History={orderId:string;orderNo:string;supplierName:string;warehouseId:string;branchId:string;page:number;rows:Receipt[];hasNext:boolean};
const field="min-h-9 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 disabled:opacity-50";
const money=(n:number)=>new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB"}).format(n/100);
function valid(v:unknown,orderId:string,page:number):v is History{
 if(!v||typeof v!=="object")return false;
 const h=v as History;
 return h.orderId===orderId&&h.page===page&&typeof h.orderNo==="string"&&typeof h.supplierName==="string"&&typeof h.warehouseId==="string"&&typeof h.branchId==="string"&&typeof h.hasNext==="boolean"&&Array.isArray(h.rows)&&h.rows.length<=20&&h.rows.every(r=>r&&typeof r.requestId==="string"&&typeof r.actorId==="string"&&typeof r.lineId==="string"&&typeof r.sku==="string"&&typeof r.evidenceRef==="string"&&typeof r.createdAt==="string"&&Number.isFinite(Date.parse(r.createdAt))&&Number.isSafeInteger(r.quantity)&&r.quantity>0&&Number.isSafeInteger(r.costMinor)&&r.costMinor>=0);
}
export function RwReceiptHistory({orderId,th,revision}:{orderId:string;th:boolean;revision:number}){
 const t=(a:string,b:string)=>th?a:b;
 const [open,setOpen]=useState(false),[page,setPage]=useState(0),[refresh,setRefresh]=useState(0),[snapshot,setSnapshot]=useState<{key:string;data:History|null}|null>(null),[printError,setPrintError]=useState(false);
 const key=orderId+":"+page+":"+refresh+":"+revision, data=snapshot?.key===key?snapshot.data:null,failed=snapshot?.key===key&&snapshot.data===null;
 useEffect(()=>{
  if(!open)return;
  const c=new AbortController();
  const timer=window.setTimeout(()=>{c.abort();setSnapshot({key,data:null});},12000);
  void fetch("/api/backoffice/rw-live-purchasing/receipts?"+new URLSearchParams({orderId,page:String(page)}),{cache:"no-store",signal:c.signal}).then(async res=>{
   const j=await res.json();if(!res.ok||!valid(j.data,orderId,page))throw Error();
   if(!c.signal.aborted)setSnapshot({key,data:j.data});
  }).catch(()=>{if(!c.signal.aborted)setSnapshot({key,data:null});}).finally(()=>window.clearTimeout(timer));
  return()=>{window.clearTimeout(timer);c.abort();};
 },[open,key,orderId,page]);
 const date=(s:string)=>new Date(s).toLocaleString(th?"th-TH":"en-GB",{timeZone:"Asia/Bangkok"});
 function print(r:Receipt){
  if(!data)return;setPrintError(false);
  try{openWarehouseDocument({title:t("ใบรับสินค้าเข้าคลัง (GRN) · รายการรับจริง","Goods receipt (GRN) · posted receipt line"),identity:"GRN-"+r.requestId,
   fields:[[t("อ้างอิงใบสั่งซื้อ","Purchase order"),data.orderNo],[t("ซัพพลายเออร์","Supplier"),data.supplierName],[t("รหัสคลัง","Warehouse ID"),data.warehouseId],[t("รหัสสาขา","Branch ID"),data.branchId],[t("วันที่รับจริง","Received at"),date(r.createdAt)],[t("ผู้รับ (รหัสผู้ใช้)","Receiver (user ID)"),r.actorId],[t("หลักฐานรับสินค้า","Receipt evidence"),r.evidenceRef]],
   headers:["SKU",t("จำนวนรับครั้งนี้","Received quantity"),t("มูลค่าสุทธิก่อน VAT","Net value before VAT")],
   rows:[[r.sku,String(r.quantity),money(r.costMinor)]],note:t("เอกสารอ้างอิงจากเหตุการณ์รับสินค้าที่บันทึกแล้ว · หนึ่งเอกสารต่อหนึ่งรายการรับ · ไม่ใช่ใบกำกับภาษีและยังไม่ลงบัญชี GL","Reference copy of a posted receipt event · one document per receipt line · not a tax invoice or GL posting"),printLabel:t("พิมพ์","Print")});
  }catch{setPrintError(true);}
 }
 return <section className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
  <button type="button" className={field} aria-expanded={open} onClick={()=>{if(!open){setPage(0);setRefresh(n=>n+1);}setOpen(v=>!v);}}>{open?t("ซ่อนประวัติรับสินค้า","Hide receipt history"):t("ประวัติรับสินค้า / GRN","Receipt history / GRN")}</button>
  {open&&<div className="mt-2 space-y-2 text-sm" aria-busy={!data&&!failed}>
   {failed?<p role="alert" className="text-red-800">{t("ไม่สามารถยืนยันประวัติการรับสินค้าได้ กรุณารีเฟรช","Receipt history could not be verified. Refresh.")}</p>:!data?<p role="status">{t("กำลังโหลดประวัติรับสินค้า...","Loading receipt history...")}</p>:data.rows.length===0?<p>{t("ไม่พบรายการรับสินค้าในหน้านี้","No receipt events on this page")}</p>:<div className="overflow-x-auto"><table className="min-w-[680px] w-full text-left text-xs"><thead><tr>{[t("วันที่รับ","Received"),"SKU",t("จำนวน","Quantity"),t("สุทธิก่อน VAT","Net before VAT"),t("หลักฐาน","Evidence"),t("เอกสาร","Document")].map(h=><th key={h} className="p-2">{h}</th>)}</tr></thead><tbody>{data.rows.map(r=><tr key={r.requestId} className="border-t"><td className="p-2">{date(r.createdAt)}</td><td className="p-2 font-mono">{r.sku}</td><td className="p-2">{r.quantity}</td><td className="p-2">{money(r.costMinor)}</td><td className="p-2 break-all max-w-40">{r.evidenceRef}</td><td className="p-2"><button type="button" className={field} onClick={()=>print(r)}>{t("พิมพ์ GRN","Print GRN")}</button></td></tr>)}</tbody></table></div>}
   {printError&&<p role="alert">{t("เปิดหน้าพิมพ์ไม่ได้ กรุณาอนุญาตป๊อปอัป","Allow print pop-ups.")}</p>}
   <div className="flex flex-wrap items-center gap-2"><button type="button" className={field} disabled={!data||page===0} onClick={()=>setPage(p=>p-1)}>{t("ก่อนหน้า","Previous")}</button><span>{t("หน้า","Page")} {page+1}</span><button type="button" className={field} disabled={!data?.hasNext||page>=9999} onClick={()=>setPage(p=>p+1)}>{t("ถัดไป","Next")}</button><button type="button" className={field} onClick={()=>setRefresh(n=>n+1)}>{t("รีเฟรช","Refresh")}</button></div>
  </div>}
 </section>;
}
