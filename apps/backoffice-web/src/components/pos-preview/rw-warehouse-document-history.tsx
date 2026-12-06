"use client";
import {useEffect,useState} from "react";
import {openWarehouseDocument} from "@/lib/retail-wholesale/warehouse-document-print";
import {RwReceiptHistory} from "@/components/pos-preview/rw-receipt-history";
type Kind="po"|"transfer";
type Line={sku:string;quantity:number;netMinor?:number;received?:number};
type Row={id:string;reference:string;counterparty?:string;warehouseId:string;status:string;createdAt:string;netMinor?:number;lines:Line[]};
type Data={kind:Kind;branchId:string;page:number;hasNext:boolean;rows:Row[]};
const money=(n:number)=>new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB"}).format(n/100);
const field="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:opacity-50";
const valid=(v:unknown,kind:Kind,page:number):v is Data=>{
 if(!v||typeof v!=="object")return false;
 const d=v as Data;
 return d.kind===kind&&d.page===page&&typeof d.branchId==="string"&&typeof d.hasNext==="boolean"&&Array.isArray(d.rows)&&d.rows.length<=10&&d.rows.every(r=>r&&typeof r.id==="string"&&typeof r.reference==="string"&&typeof r.warehouseId==="string"&&typeof r.status==="string"&&Number.isFinite(Date.parse(r.createdAt))&&Array.isArray(r.lines)&&r.lines.length>0&&r.lines.length<=100&&r.lines.every(l=>typeof l.sku==="string"&&Number.isSafeInteger(l.quantity)&&l.quantity>0&&(kind==="po"?Number.isSafeInteger(l.netMinor)&&Number(l.netMinor)>=0:Number.isSafeInteger(l.received)&&Number(l.received)>=0&&Number(l.received)<=l.quantity))&&(kind==="transfer"||typeof r.counterparty==="string"&&Number.isSafeInteger(r.netMinor)));
};
export function RwWarehouseDocumentHistory({th,purchasing,transfer,revision}:{th:boolean;purchasing:boolean;transfer:boolean;revision:number}){
 const t=(a:string,b:string)=>th?a:b;
 const [kind,setKind]=useState<Kind>(purchasing?"po":"transfer"),[input,setInput]=useState(""),[reference,setReference]=useState(""),[page,setPage]=useState(0),[refresh,setRefresh]=useState(0),[snapshot,setSnapshot]=useState<{key:string;data:Data|null}|null>(null),[printError,setPrintError]=useState("");
 const allowed=kind==="po"?purchasing:transfer;
 const key=JSON.stringify([kind,reference,page,revision,refresh]),data=allowed&&snapshot?.key===key?snapshot.data:null,failed=allowed&&snapshot?.key===key&&snapshot.data===null;
 useEffect(()=>{
  if(!allowed)return;
  const c=new AbortController();
  const timer=window.setTimeout(()=>{c.abort();setSnapshot({key,data:null});},12000);
  void fetch("/api/backoffice/rw-live-warehouse/documents?"+new URLSearchParams({kind,page:String(page),reference}),{cache:"no-store",signal:c.signal}).then(async r=>{
   const j=await r.json();if(!r.ok||!valid(j.data,kind,page))throw Error();
   if(!c.signal.aborted)setSnapshot({key,data:j.data});
  }).catch(()=>{if(!c.signal.aborted)setSnapshot({key,data:null});}).finally(()=>window.clearTimeout(timer));
  return()=>{window.clearTimeout(timer);c.abort();};
 },[allowed,key,kind,page,reference]);
 const date=(s:string)=>new Date(s).toLocaleString(th?"th-TH":"en-GB",{timeZone:"Asia/Bangkok"});
 const labels:Record<string,string>={draft:t("ร่าง","Draft"),approved:t("อนุมัติแล้ว","Approved"),in_transit:t("ระหว่างทาง","In transit"),partially_received:t("รับบางส่วน","Partially received"),received:t("รับครบ","Received")};
 function choose(next:Kind){setKind(next);setPage(0);setReference("");setInput("");setPrintError("");}
 function print(r:Row){
  if(!data)return;
  setPrintError("");
  try{
   const po=data.kind==="po";
   openWarehouseDocument({title:po?t("ใบสั่งซื้อ (PO)","Purchase order (PO)"):t("ใบโอนสินค้า / ตรวจรับ","Transfer / receipt summary"),identity:r.reference,
    fields:[[t("รหัสอ้างอิง","Reference ID"),r.id],[t("สถานะ","Status"),labels[r.status]??r.status],[t("วันที่สร้าง","Created"),date(r.createdAt)],[t("รหัสคลัง","Warehouse ID"),r.warehouseId],[t("รหัสสาขา","Branch ID"),data.branchId],...(po?[[t("ผู้จำหน่าย","Supplier"),r.counterparty??""],[t("ยอดสุทธิก่อน VAT","Net before VAT"),money(r.netMinor??0)]] as [string,string][]:[])],
    headers:po?["SKU",t("จำนวน","Quantity"),t("ยอดสุทธิก่อน VAT","Net before VAT")]:["SKU",t("จำนวนส่ง","Sent quantity"),t("จำนวนรับแล้ว","Received"),t("คงรับ","Outstanding")],
    rows:r.lines.map(l=>po?[l.sku,String(l.quantity),money(l.netMinor??0)]:[l.sku,String(l.quantity),String(l.received),String(l.quantity-Number(l.received))]),
    note:t("สำเนาข้อมูลที่บันทึกในระบบ ณ เวลาที่เรียกดู · ไม่ใช่ใบกำกับภาษีหรือหลักฐานลงบัญชี GL","Stored document snapshot at time of retrieval · not a tax invoice or GL posting"),printLabel:t("พิมพ์","Print")});
  }catch{setPrintError(t("เปิดเอกสารไม่ได้ กรุณาอนุญาตป๊อปอัป","Unable to open document. Allow pop-ups."));}
 }
 return <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
 <header><h2 className="text-lg font-bold">{t("ประวัติเอกสารคลังสินค้า","Warehouse document history")}</h2><p className="text-xs text-slate-600">{t("ใบสั่งซื้อ / ใบรับสินค้า GRN / ใบโอน · เฉพาะสาขาที่เข้าสู่ระบบ","PO / GRN / transfer · signed-in branch only")}</p></header>
 <div className="flex flex-wrap gap-2">{(["po","transfer"] as const).map(k=><button type="button" key={k} disabled={k==="po"?!purchasing:!transfer} aria-pressed={kind===k} onClick={()=>choose(k)} className={field+(kind===k?" border-blue-700 font-bold text-blue-800":"")}>{k==="po"?t("ใบสั่งซื้อ / GRN","PO / GRN"):t("ใบโอน / ตรวจรับ","Transfer / receipt")}</button>)}</div>
 <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();setPage(0);setReference(input.trim());setRefresh(n=>n+1);}}>
 <input aria-label={t("ค้นหาเลขเอกสาร","Document reference")} className={field+" min-w-0 flex-1"} value={input} onChange={e=>setInput(e.target.value)} maxLength={90} disabled={!allowed} placeholder={kind==="po"?t("เลขที่ใบสั่งซื้อ (ตรงกันทั้งหมด)","Exact PO number"):t("รหัสใบโอน UUID เต็ม","Full transfer UUID")}/>
 <button type="submit" className={field} disabled={!allowed}>{t("ค้นหา","Search")}</button><button type="button" className={field} disabled={!allowed} onClick={()=>{setInput("");setReference("");setPage(0);setRefresh(n=>n+1);}}>{t("ล้าง","Clear")}</button>
 </form>
 {!allowed?<p role="status" className="text-sm text-amber-800">{t("ยังไม่ได้เปิดสิทธิ์เอกสารประเภทนี้","This document type is not enabled")}</p>:failed?<p role="alert" className="text-sm text-red-800">{t("ไม่สามารถตรวจสอบประวัติได้ กรุณาตรวจเลขเอกสารหรือรีเฟรช","History unavailable. Check reference or refresh.")}</p>:!data?<p role="status" className="text-sm">{t("กำลังโหลดเอกสาร...","Loading documents...")}</p>:data.rows.length===0?<p className="text-sm">{t("ไม่พบเอกสารในสาขานี้","No matching documents in this branch")}</p>:data.rows.map(r=><article key={r.id} className="space-y-2 rounded-lg border border-slate-200 p-3"><div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><strong className="break-all">{r.reference}</strong><p className="text-xs text-slate-600">{date(r.createdAt)} · {labels[r.status]??r.status}{r.counterparty?" · "+r.counterparty:""} · {r.lines.length} {t("รายการ","lines")}</p></div><button type="button" className={field} onClick={()=>print(r)}>{t("พิมพ์ A4","Print A4")}</button></div><details><summary className="cursor-pointer text-sm font-medium text-blue-800">{t("ดูรายการสินค้า","View product lines")}</summary><div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr><th className="p-2">SKU</th><th className="p-2">{t("จำนวน","Quantity")}</th><th className="p-2">{kind==="po"?t("สุทธิก่อน VAT","Net before VAT"):t("รับแล้ว","Received")}</th></tr></thead><tbody>{r.lines.map((l,i)=><tr key={i} className="border-t"><td className="p-2 font-mono">{l.sku}</td><td className="p-2">{l.quantity}</td><td className="p-2">{kind==="po"?money(l.netMinor??0):l.received}</td></tr>)}</tbody></table></div></details>{kind==="po"&&<RwReceiptHistory orderId={r.id} th={th} revision={revision+refresh}/>}</article>)}
 {printError&&<p role="alert" className="text-sm text-red-800">{printError}</p>}
 <div className="flex flex-wrap items-center gap-2"><button type="button" className={field} disabled={!data||page===0} onClick={()=>setPage(p=>p-1)}>{t("ก่อนหน้า","Previous")}</button><span className="text-sm">{t("หน้า","Page")} {page+1}</span><button type="button" className={field} disabled={!data?.hasNext||page>=9999} onClick={()=>setPage(p=>p+1)}>{t("ถัดไป","Next")}</button><button type="button" className={field} disabled={!allowed} onClick={()=>setRefresh(n=>n+1)}>{t("รีเฟรช","Refresh")}</button></div>
 </section>;
}
