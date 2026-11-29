"use client";
import {useEffect,useState} from "react";
import {formatWarehouseMinor,parseRwLiveWarehouseSummary,type WarehouseSummary} from "@/lib/retail-wholesale/live-warehouse-summary";
export function RwLiveWarehouseSummary({th}:{th:boolean}){
 const [data,setData]=useState<WarehouseSummary|null>(null),[failed,setFailed]=useState(false),[refresh,setRefresh]=useState(0);
 useEffect(()=>{const c=new AbortController();void fetch("/api/backoffice/rw-live-warehouse",{cache:"no-store",signal:c.signal}).then(async r=>{const j=await r.json();const parsed=parseRwLiveWarehouseSummary(j.data);if(!r.ok||!parsed)throw new Error("RW_WAREHOUSE_UNAVAILABLE");if(!c.signal.aborted){setData(parsed);setFailed(false);}}).catch(()=>{if(!c.signal.aborted){setData(null);setFailed(true);}});return()=>c.abort();},[refresh]);
 return <section className="m-4 space-y-3 rounded-lg border border-slate-200 bg-white p-5">
 <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-extrabold text-slate-900">{th?"คลังสินค้ากลาง · ข้อมูลจริง (อ่านอย่างเดียว)":"Central warehouse · live read-only"}</h3><button type="button" onClick={()=>{setData(null);setFailed(false);setRefresh(n=>n+1);}} className="rounded border px-3 py-2 text-sm">{th?"รีเฟรช":"Refresh"}</button></div>
 <p className="text-sm text-amber-800">{th?"ยังไม่เปิดรับสินค้า โอนสินค้า จัดซื้อ หรือบันทึกบัญชี":"Receiving, transfers, purchasing and posting remain disabled."}</p>
 {failed?<p role="alert">{th?"ตรวจสอบข้อมูลไม่ได้ ยังไม่แสดงยอด":"Unable to verify data; no balances shown."}</p>:!data?<p role="status">{th?"กำลังตรวจสอบ":"Checking"}</p>:!data.enrolled?<p>{th?"สาขาปัจจุบันยังไม่ได้รับอนุมัติให้อ่านข้อมูลคลังกลาง":"Current branch is not enrolled for warehouse visibility."}</p>:<>
 <div className="grid gap-2 sm:grid-cols-3">{[[th?"ใบสั่งซื้อสาขานี้":"Branch PO",data.branch_documents.purchase_orders],[th?"ใบแจ้งหนี้ผู้จำหน่าย":"Supplier invoices",data.branch_documents.supplier_invoices],[th?"โอนเข้ารอรับ":"Incoming transfers",data.branch_documents.incoming_transfers]].map(([label,count])=><div key={label} className="rounded border p-3"><p className="text-sm">{label}</p><strong>{count}</strong></div>)}</div>
 <p className="text-sm">{th?"คลังกลางทั้งหมดของกิจการ":"Tenant-wide central warehouses"}</p>
 {data.warehouses.length===0?<p>{th?"ยังไม่มีคลังสินค้า":"No warehouse records."}</p>:<div className="overflow-auto"><table className="w-full text-sm"><thead><tr><th className="text-left">{th?"คลัง":"Warehouse"}</th><th className="text-right">SKU</th><th className="text-right">{th?"มูลค่า (บาท)":"Value (THB)"}</th></tr></thead><tbody>{data.warehouses.map(w=><tr className="border-t" key={w.id}><td className="py-2">{w.code} · {w.name}{!w.active?" (inactive)":""}</td><td className="text-right">{w.sku_count}</td><td className="text-right">{formatWarehouseMinor(w.carrying_minor)}</td></tr>)}</tbody></table></div>}</>}
 </section>;
}
