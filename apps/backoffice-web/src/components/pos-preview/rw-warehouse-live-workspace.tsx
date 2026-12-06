"use client";
import {useEffect,useState} from "react";
import {RwProcurementWorkspace} from "@/components/pos-preview/rw-procurement-workspace";
import {RwLiveTransferDraft} from "@/components/pos-preview/rw-live-transfer-draft";
import {RwWarehouseDocumentHistory} from "@/components/pos-preview/rw-warehouse-document-history";
import {parseWarehouseInventory,warehouseUnitMinor,type Inventory} from "@/lib/retail-wholesale/live-warehouse-inventory";
import {formatWarehouseMinor} from "@/lib/retail-wholesale/live-warehouse-summary";
type Tab="overview"|"master"|"purchase"|"receive"|"transfer"|"history";
export function RwWarehouseLiveWorkspace({th,canRead,master,purchasing,receipt,transfer}:{th:boolean;canRead:boolean;master:boolean;purchasing:boolean;receipt:boolean;transfer:boolean}){
 const t=(a:string,b:string)=>th?a:b;
 const [tab,setTab]=useState<Tab>("overview"),[data,setData]=useState<Inventory|null>(null),[failed,setFailed]=useState(false),[page,setPage]=useState(0),[search,setSearch]=useState(""),[query,setQuery]=useState(""),[version,setVersion]=useState(0);
 const [visited,setVisited]=useState({procurement:false,transfer:false});
 const changed=()=>setVersion(v=>v+1);
 useEffect(()=>{if(!canRead||tab!=="overview")return;const c=new AbortController();
 // Bound only this read. A timeout is an unavailable snapshot, never a zero balance.
 const deadline=window.setTimeout(()=>{if(c.signal.aborted)return;c.abort();setData(null);setFailed(true);},12000);
 void fetch("/api/backoffice/rw-live-warehouse/inventory?"+new URLSearchParams({page:String(page),q:query}),{cache:"no-store",signal:c.signal}).then(async r=>{const j=await r.json();const parsed=parseWarehouseInventory(j.data);if(!r.ok||!parsed||parsed.page!==page)throw Error();if(!c.signal.aborted){setData(parsed);setFailed(false);}}).catch(()=>{if(!c.signal.aborted){setData(null);setFailed(true);}}).finally(()=>window.clearTimeout(deadline));
 return()=>{window.clearTimeout(deadline);c.abort();};
 },[canRead,tab,page,query,version]);
 const items:{key:Tab;label:string;enabled:boolean}[]=[{key:"overview",label:t("ภาพรวมคลัง","Overview"),enabled:true},{key:"master",label:t("จัดการคลัง / SKU","Warehouses / SKU"),enabled:master},{key:"purchase",label:t("จัดซื้อ","Purchasing"),enabled:purchasing},{key:"receive",label:t("รับสินค้า","Goods receipt"),enabled:receipt},{key:"transfer",label:t("โอนเข้าสาขา / ตรวจรับ","Transfer to branch / receipt"),enabled:transfer},{key:"history",label:t("ประวัติเอกสาร","Document history"),enabled:purchasing||transfer}];
 const field="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900";
 const label=(v:string|null|undefined)=>v==null?"—":BigInt(v).toLocaleString(th?"th-TH":"en-US");
 const money=(v:string|null|undefined)=>v==null?"—":"฿"+formatWarehouseMinor(v);
 const current=canRead?data:null;
 const select=(next:Tab)=>{
  if(next===tab||!items.some(item=>item.key===next&&item.enabled))return;
  if(next==="overview"){setData(null);setFailed(false);}
  // Mount only after the operator visits a module. Keep visited modules mounted
  // so switching tabs cannot discard drafts or an uncertain write request ID.
  if(next==="transfer")setVisited(v=>({...v,transfer:true}));
  if(next==="master"||next==="purchase"||next==="receive")setVisited(v=>({...v,procurement:true}));
  setTab(next);
 };
 return <section className="min-w-0 space-y-4 p-3 sm:p-4 text-slate-900" data-testid="rw-warehouse-workspace">
 <nav aria-label={t("เมนูคลังสินค้า","Warehouse menu")} className="flex flex-wrap gap-2">{items.map(item=><button key={item.key} type="button" disabled={!item.enabled} aria-pressed={tab===item.key} onClick={()=>select(item.key)} className="min-h-10 rounded-lg border border-slate-300 px-4 text-sm font-bold disabled:opacity-50" style={{color:tab===item.key?"#fff":"#1e293b",backgroundColor:tab===item.key?"#1d4ed8":"#fff"}}>{item.label}</button>)}</nav>
 {!canRead&&<div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><strong>{t("ยังไม่พร้อมใช้งานคลังสินค้าสำหรับบัญชี/สาขานี้","Warehouse is not available for this account/branch")}</strong><p className="mt-1">{t("ต้องมีสิทธิ์เจ้าของร้านและเปิดใช้งานคลังสำหรับสาขาปัจจุบันก่อน ยอดที่ไม่ทราบจะแสดงเป็น — ไม่ใช่ 0","Owner access and warehouse enrollment for the current branch are required. Unknown totals are shown as —, not zero.")}</p></div>}
 {canRead&&(!master||!purchasing||!receipt||!transfer)&&<div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><strong>{t("บางขั้นตอนยังไม่เปิดใช้งาน","Some operations are not enabled")}</strong><p className="mt-1">{items.filter(i=>!i.enabled).map(i=>i.label).join(" · ")}</p><p>{t("ติดต่อผู้ดูแลระบบเพื่อตรวจสอบการเปิดใช้งานโมดูล ไม่ใช่การขออนุมัติธุรกรรมจาก IT","Contact support to verify module availability, not to approve business transactions.")}</p></div>}
  <div hidden={tab!=="overview"} aria-busy={canRead&&!current&&!failed} className="space-y-3">
 <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[[t("จำนวนคลัง","Warehouses"),label(current?.warehouse_count)],[t("จำนวน SKU","SKUs"),label(current?.sku_count)],[t("สินค้าคงเหลือ (ชิ้น)","On hand (pieces)"),label(current?.quantity)],[t("มูลค่าคลัง","Warehouse value"),money(current?.carrying_minor)]].map(([k,v])=><div key={k} className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs font-semibold text-slate-600">{k}</p><p className="mt-2 text-xl font-extrabold tabular-nums">{v}</p></div>)}</div>
 <div className="rounded-xl border border-slate-200 bg-white"><div className="flex flex-wrap items-center justify-between gap-2 border-b p-3"><div><h3 className="font-bold">{t("รายการสินค้าในคลังกลาง","Central warehouse inventory")}</h3><p className="text-xs text-slate-600">{t("สินค้าระหว่างทาง","In transit")}: {label(current?.transit_quantity)}</p></div><div className="flex flex-wrap gap-2">{([{key:"master",label:t("เพิ่มคลัง","Add warehouse"),enabled:master},{key:"receive",label:t("รับสินค้า","Receive"),enabled:receipt},{key:"transfer",label:t("ออกใบโอน","Transfer"),enabled:transfer}] as const).map(x=><button type="button" key={x.key} disabled={!x.enabled} onClick={()=>select(x.key)} className={field+" font-semibold disabled:opacity-50"}>{x.label}</button>)}</div></div>
 <form onSubmit={e=>{e.preventDefault();setData(null);setFailed(false);setPage(0);setQuery(search.trim());changed();}} className="flex flex-wrap gap-2 p-3"><input aria-label={t("ค้นหาคลังหรือ SKU","Search warehouse or SKU")} value={search} maxLength={120} disabled={!canRead} onChange={e=>setSearch(e.target.value)} placeholder={t("ค้นหาคลัง / SKU / ชื่อสินค้าในสาขา","Warehouse / SKU / branch product name")} className={field+" min-w-0 flex-1"}/><button type="submit" disabled={!canRead} className={field}>{t("ค้นหา","Search")}</button><button type="button" disabled={!canRead} className={field} onClick={()=>{setData(null);setFailed(false);changed();}}>{t("รีเฟรช","Refresh")}</button></form>
 <div className="overflow-x-auto"><table className="w-full min-w-[820px] text-left text-sm"><thead className="bg-slate-100 text-slate-700"><tr>{[t("คลัง","Warehouse"),"SKU",t("สินค้า (สาขาปัจจุบัน)","Product (current branch)"),t("คงเหลือ","On hand"),t("ระหว่างทาง","In transit"),t("ต้นทุนเฉลี่ย/หน่วย","Avg cost/unit"),t("มูลค่า","Value")].map(h=><th key={h} className="p-3">{h}</th>)}</tr></thead><tbody>
 {current?.rows.map(r=><tr key={r.warehouse_id+":"+r.sku} className="border-t border-slate-100"><td className="p-3">{r.code} · {r.warehouse_name}</td><td className="p-3 font-mono">{r.sku}</td><td className="p-3">{r.product_name??"—"}</td><td className="p-3 tabular-nums">{label(r.quantity)}</td><td className="p-3 tabular-nums">{label(r.transit_quantity)}</td><td className="p-3 tabular-nums">{money(warehouseUnitMinor(r.quantity,r.carrying_minor))}</td><td className="p-3 tabular-nums">{money(r.carrying_minor)}</td></tr>)}
 {!current?.rows.length&&<tr><td colSpan={7} className="p-10 text-center text-sm text-slate-600">{!canRead?t("ยังไม่มีสิทธิ์เข้าดูข้อมูลคลังของสาขานี้","Warehouse data is not authorized for this branch"):failed?t("ไม่สามารถโหลดข้อมูลคลังได้ กรุณาลองใหม่","Unable to load inventory. Retry."):!current?t("กำลังโหลดข้อมูล","Loading inventory"):t("ไม่พบรายการสินค้าคลัง","No matching inventory records")}</td></tr>}
 </tbody></table></div><div className="flex flex-wrap items-center justify-between gap-2 border-t p-3 text-xs"><span>{current?label(current.filtered_count)+" "+t("รายการ","records"):"—"}</span><div className="flex items-center gap-2"><button type="button" className={field} disabled={!current||page===0} onClick={()=>{setData(null);setPage(p=>p-1);}}>{t("ก่อนหน้า","Previous")}</button><span>{t("หน้า","Page")} {page+1}</span><button type="button" className={field} disabled={!current||BigInt(current.filtered_count)<=BigInt((page+1)*50)||page>=9999} onClick={()=>{setData(null);setPage(p=>p+1);}}>{t("ถัดไป","Next")}</button></div></div></div>
 <p className="text-xs text-slate-600">{t("ยอดคลังกลางแยกจากสต๊อกสาขา · ต้นทุนเฉลี่ยแสดงจากมูลค่าคงเหลือ · ไม่ใช่รายงานบัญชี GL","Central warehouse is separate from branch stock · displayed average cost is derived from carrying value · not a GL report")}</p></div>
 {visited.procurement&&(master||purchasing||receipt)&&<div hidden={tab!=="master"&&tab!=="purchase"&&tab!=="receive"}><RwProcurementWorkspace th={th} live mode={tab==="master"?"master":tab==="receive"?"receive":"purchase"} onChanged={changed}/></div>}
 {visited.transfer&&transfer&&<div hidden={tab!=="transfer"}><RwLiveTransferDraft th={th} onChanged={changed}/></div>}
 {tab==="history"&&(purchasing||transfer)&&<RwWarehouseDocumentHistory th={th} purchasing={purchasing} transfer={transfer} revision={version}/>}
 </section>;
}
