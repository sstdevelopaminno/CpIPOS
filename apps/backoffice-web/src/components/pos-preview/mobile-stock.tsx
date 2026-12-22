"use client";

import { useState, useTransition, useMemo, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { RwProductPopup, type RwCatalogEditorItem } from "./rw-product-popup";
import { RwMobileBarcodeCamera } from "./rw-mobile-barcode-camera";
import { RwBranchStockAdjustment, type RwStockChoice } from "./rw-branch-stock-adjustment";
import { buildSuphalakCatalogSearchIndex, searchSuphalakCatalog } from "@/lib/retail-wholesale/suphalak-catalog-search";
import { rwStockSearch } from "@/lib/retail-wholesale/stock-toolbar";
import { normalizeProductSku, isValidProductSku } from "@/lib/product-sku";

type Product = RwStockChoice & RwCatalogEditorItem;
type Props = {
  th:boolean; branchId:string; branchName:string; catalog:boolean; stock:boolean; referenceCostEnabled?:boolean;
  suphalakBranch002PhotoPicker?:boolean;
  suphalakCatalogSearchEnabled?:boolean;
  categories:{name:string;productCount:number}[]; units:string[]|null; products:Product[];
};

export function MobileStock({th,branchId,branchName,catalog,stock,referenceCostEnabled=false,suphalakBranch002PhotoPicker=false,suphalakCatalogSearchEnabled=false,categories,units,products:serverProducts}:Props) {
  const t = (thai:string,en:string) => th ? thai : en;
  const router = useRouter();
  const [refreshing,refresh] = useTransition();
  const [query,setQuery] = useState("");
  const [scan,setScan] = useState("");
  const [picked,setPicked] = useState("");
  const [camera,setCamera] = useState(0);
  const [overrides,setOverrides]=useState<Record<string,{quantity:number;cost:number|null}>>({});
  useEffect(()=>{setOverrides({});},[serverProducts,branchId]);
  const products=useMemo(()=>serverProducts.map(p=>overrides[p.id]?{...p,stock_on_hand_units:overrides[p.id].quantity,rw_cost:overrides[p.id].cost??p.rw_cost}:p),[serverProducts,overrides]);
  const catalogSearchIndex = useMemo(()=>suphalakCatalogSearchEnabled?buildSuphalakCatalogSearchIndex(serverProducts):null,[serverProducts,suphalakCatalogSearchEnabled]);
  const matches = useMemo(()=>{
    if(!catalogSearchIndex || !query.trim()) return rwStockSearch(products,query);
    const result=searchSuphalakCatalog(products.filter(p=>p.is_active),catalogSearchIndex,query);
    return {exact:result.exact,items:result.items.slice(0,30)};
  },[products,query,catalogSearchIndex]);
  const selected = products.find(p=>p.id===picked) ?? matches.exact;
  const items = selected ? [selected] : matches.items;
  const initialSku = !selected && isValidProductSku(scan) ? scan : "";
  function change(value:string,scanned=false) {
    setQuery(value);
    setScan(scanned ? normalizeProductSku(value) : "");
    setPicked("");
  }
  const [tab,setTab]=useState<"home"|"products"|"scan"|"summary"|"settings">("home");
  const [photoMode,setPhotoMode]=useState(false);
  const searchInput=useRef<HTMLInputElement>(null);
  const adjustTrigger=useRef<HTMLDivElement>(null);
  const summary=useMemo(()=>({total:products.length,positive:products.filter(p=>p.is_active&&typeof p.stock_on_hand_units==="number"&&p.stock_on_hand_units>0).length,zero:products.filter(p=>p.is_active&&p.stock_on_hand_units===0).length}),[products]);
  function go(next:typeof tab){
    setTab(next);setPhotoMode(false);setCamera(x=>x+1);
    if(next==="home"){change("");}
  }
  function find(photo=false){setPhotoMode(photo);setTab("products");setCamera(x=>x+1);requestAnimationFrame(()=>searchInput.current?.focus());}
  const tile="flex min-h-28 w-full flex-col items-center justify-center gap-1 rounded-2xl px-2 py-3 text-center font-bold text-white shadow-sm disabled:opacity-50";
  const icon=(name:string,size=28)=> <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{
    name==="home"?<><path d="m3 10 9-7 9 7v10H3Z"/><path d="M9 20v-7h6v7"/></>:
    name==="add"?<><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 7v10M7 12h10"/></>:
    name==="adjust"?<><path d="M8 20V4m-4 4 4-4 4 4M16 4v16m-4-4 4 4 4-4"/></>:
    name==="photo"?<><path d="M3 7h5l2-3h4l2 3h5v13H3Z"/><circle cx="12" cy="13" r="4"/></>:
    name==="scan"?<><path d="M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5M7 7v10m3-10v10m4-10v10m3-10v10"/></>:
    name==="summary"?<><path d="M3 20h18M6 16V9m6 7V4m6 12v-5"/></>:
    name==="settings"?<><circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/></>:
    name==="refresh"?<><path d="M20 10a8 8 0 1 0-2 8m2-13v5h-5"/></>:
    <><path d="m3 7 9-5 9 5v10l-9 5-9-5Zm0 0 9 5 9-5M12 12v10"/></>
  }</svg>;
  const tileContent=(name:string,title:string,sub:string)=><>{icon(name,32)}<span className="text-base leading-tight">{title}</span><span className="text-xs font-normal leading-snug text-white/90">{sub}</span></>;
  const nav=[{key:"home",label:t("หน้าหลัก","Home"),icon:"home"},{key:"products",label:t("สินค้า","Products"),icon:"box"},{key:"scan",label:t("สแกน","Scan"),icon:"scan"},{key:"summary",label:t("รายงาน","Summary"),icon:"summary"},{key:"settings",label:t("ตั้งค่า","Settings"),icon:"settings"}] as const;
  return <main className="mx-auto min-h-[100dvh] w-full min-w-0 max-w-2xl bg-slate-50 pb-[calc(6rem+env(safe-area-inset-bottom))]">
    <header className="bg-gradient-to-br from-[#08245c] to-[#0751be] px-4 pb-7 pt-[max(1rem,env(safe-area-inset-top))] text-white">
      <div className="flex items-center gap-3">
        <Image src="/icons/cpipos-browser-icon.png" alt="CpiPOS" width={44} height={44} className="shrink-0 rounded-xl bg-white"/>
        <div className="min-w-0 flex-1"><h1 className="text-xl font-extrabold tracking-tight">CpiPOS Stock</h1><p className="text-xs text-blue-100">{t("ระบบจัดการสินค้าและสต๊อก","Inventory management")}</p></div>
        <button type="button" aria-label={t("รีเฟรชข้อมูล","Refresh data")} disabled={refreshing} onClick={()=>refresh(()=>router.refresh())} className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white/15 disabled:opacity-50">{icon("refresh",23)}</button>
      </div>
    </header>
    <div className="-mt-3 space-y-3 px-3 sm:px-5">
      <section className="flex items-center gap-3 rounded-2xl border border-blue-100 bg-white p-3 shadow-sm">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-800">{icon("box")}</span>
        <div className="min-w-0 flex-1"><p className="text-xs font-medium text-slate-500">{t("สาขาที่กำลังปฏิบัติงาน","Current branch")}</p><p className="break-words font-extrabold text-slate-900">{branchName}</p></div>
        <span className="rounded-full bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-800">{t("สาขาปัจจุบัน","Current")}</span>
      </section>
      <div className={tab==="home"||tab==="scan"?"space-y-3":"hidden"}>
        <RwMobileBarcodeCamera key={camera} hero th={th} disabled={refreshing||(tab!=="home"&&tab!=="scan")} onScan={value=>{change(value,true);setTab("products");}}/>
        {tab==="home"&&<div className="grid grid-cols-2 gap-3" onClickCapture={event=>{if(event.target instanceof Element&&event.target.closest("button")&&event.currentTarget.contains(event.target))setCamera(x=>x+1);}}>
          <RwProductPopup portrait referenceCostEnabled={referenceCostEnabled} th={th} enabled={catalog&&!refreshing} branchId={branchId} categories={categories} unitOptions={units} initialSku={initialSku} onFindExisting={value=>{change(value);setTab("products");refresh(()=>router.refresh());}} triggerClassName={tile+" bg-gradient-to-br from-emerald-500 to-green-700"} triggerContent={tileContent("add",t("เพิ่มสินค้า","Add product"),t("สร้างรายการสินค้าใหม่","Create item"))} suphalakBranch002PhotoPicker={suphalakBranch002PhotoPicker}/>
          <button type="button" disabled={!stock||refreshing} onClick={()=>adjustTrigger.current?.querySelector<HTMLButtonElement>("button")?.click()} className={tile+" bg-gradient-to-br from-orange-500 to-orange-700"}>{tileContent("adjust",t("เพิ่ม/ตัดสต๊อก","Adjust stock"),t("ปรับยอดสินค้า","Change balance"))}</button>
          <button type="button" onClick={()=>find(true)} disabled={!catalog} className={tile+" bg-gradient-to-br from-violet-500 to-violet-700"}>{tileContent("photo",t("ถ่ายรูปสินค้า","Product photo"),t("ค้นหา / เพิ่มรูป","Find / add photo"))}</button>
          <button type="button" onClick={()=>find()} className={tile+" bg-gradient-to-br from-sky-500 to-blue-700"}>{tileContent("box",t("รายการสินค้า","Products"),t("ค้นหา / แก้ไขสินค้า","Find / edit item"))}</button>
        </div>}
      </div>
      {(tab==="products"||tab==="scan")&&<section className="space-y-3 rounded-2xl border bg-white p-3 shadow-sm">
        <h2 className="font-extrabold text-slate-900">{photoMode?t("ค้นหาสินค้าเพื่อถ่ายรูป","Find product for photo"):t("ค้นหาสินค้า","Find product")}</h2>
        <div className="flex gap-2"><input ref={searchInput} type="search" autoComplete="off" value={query} onChange={e=>change(e.target.value)} placeholder={t("ชื่อสินค้า หรือบาร์โค้ด","Name or barcode")} aria-label={t("ค้นหาสินค้า","Search products")} className="min-h-12 min-w-0 flex-1 rounded-xl border border-slate-300 px-3 text-base"/>{(query||picked)&&<button type="button" onClick={()=>change("")} className="px-2 text-sm font-bold text-blue-700">{t("ล้าง","Clear")}</button>}</div>
        {selected&&<div role="status" className="rounded-xl bg-teal-50 p-3 text-teal-950"><strong className="block break-words">{selected.name}</strong><span className="break-all text-sm">{selected.sku}</span><p className="mt-1 font-bold">{t("คงเหลือ","On hand")} {selected.stock_on_hand_units??"—"} {selected.sell_unit}</p></div>}
        {query.trim()&&!items.length&&<p role="status" className="text-sm text-amber-800">{t("ไม่พบสินค้าในสาขานี้","No product in this branch")}</p>}
        <div className="grid gap-2" onClickCapture={event=>{if(event.target instanceof Element&&event.target.closest("button")&&event.currentTarget.contains(event.target))setCamera(x=>x+1);}}>
          <button type="button" disabled={!stock||refreshing} onClick={()=>adjustTrigger.current?.querySelector<HTMLButtonElement>("button")?.click()} className="min-h-12 rounded-xl bg-teal-700 px-3 font-bold text-white disabled:opacity-50">{t("เพิ่ม/ตัดสต๊อก","Adjust stock")}</button>
          {selected&&<RwProductPopup key={selected.id} portrait referenceCostEnabled={referenceCostEnabled} th={th} enabled={catalog&&!refreshing} branchId={branchId} categories={categories} unitOptions={units} product={selected} buttonLabel={photoMode?t("แก้ไข / ถ่ายรูปสินค้า","Edit / take photo"):t("แก้ไขข้อมูลสินค้าเดิม","Edit existing product")} suphalakBranch002PhotoPicker={suphalakBranch002PhotoPicker}/>}
          <RwProductPopup portrait referenceCostEnabled={referenceCostEnabled} th={th} enabled={catalog&&!refreshing} branchId={branchId} categories={categories} unitOptions={units} initialSku={initialSku} onFindExisting={value=>{change(value);refresh(()=>router.refresh());}} buttonLabel={t("+ เพิ่มสินค้าและถ่ายรูป","+ Add product and photo")} suphalakBranch002PhotoPicker={suphalakBranch002PhotoPicker}/>
        </div>
        {!query.trim()&&<p className="text-center text-sm text-slate-500">{t("ค้นหาหรือสแกนเพื่อแสดงสินค้า","Search or scan to show products")}</p>}
        {!selected&&query.trim()&&items.length>0&&<div className="divide-y rounded-xl border">{items.map(p=><button type="button" key={p.id} onClick={()=>{setPicked(p.id);setCamera(x=>x+1);}} className="flex min-h-16 w-full items-center justify-between gap-3 p-3 text-left"><span className="min-w-0 break-words font-semibold">{p.name}<small className="block break-all font-normal text-slate-500">{p.sku}</small></span><span className="shrink-0 font-bold text-teal-800">{p.stock_on_hand_units??"—"}</span></button>)}</div>}
      </section>}
      {(tab==="home"||tab==="summary")&&<section className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
        <h2 className="mb-3 font-extrabold text-slate-900">{t("ข้อมูลสต๊อก (สาขานี้)","Branch stock summary")}</h2>
        <div className="grid grid-cols-3 gap-2">{[{label:t("สินค้าทั้งหมด","All items"),value:summary.total,style:"bg-blue-50 text-blue-800",icon:"box"},{label:t("มีสต๊อก","In stock"),value:summary.positive,style:"bg-emerald-50 text-emerald-800",icon:"add"},{label:t("หมดสต๊อก","Out of stock"),value:summary.zero,style:"bg-red-50 text-red-800",icon:"summary"}].map(item=><div key={item.label} className={"flex min-w-0 flex-col items-center gap-1 rounded-xl px-1 py-3 text-center "+item.style}>{icon(item.icon,22)}<span className="text-xs font-semibold">{item.label}</span><strong className="text-xl tabular-nums">{item.value.toLocaleString()}</strong></div>)}</div>
        <p className="mt-2 text-xs text-slate-500">{t("ยอดตามข้อมูลที่โหลดล่าสุด กดรีเฟรชเพื่อดูยอดปัจจุบัน","Latest loaded snapshot. Refresh for current balances.")}</p>
      </section>}
      {tab==="settings"&&<section className="space-y-3 rounded-2xl border bg-white p-4"><h2 className="font-bold">{t("ตั้งค่าการใช้งาน","Settings")}</h2><p className="text-sm">{t("สาขาถูกกำหนดโดยบัญชีที่เข้าสู่ระบบและ QR Code","Branch is determined by login and QR code.")}</p><button type="button" disabled={refreshing} onClick={()=>refresh(()=>router.refresh())} className="min-h-11 w-full rounded-xl bg-blue-700 text-white">{t("รีเฟรชข้อมูล","Refresh data")}</button><a href="/login/store?from=pos-session&stock=mobile" className="block rounded-xl border p-3 text-center text-sm font-semibold text-blue-800">{t("เข้าสู่ระบบใหม่เพื่อเปลี่ยนสาขา","Sign in again to change branch")}</a></section>}
      {(!stock||!catalog)&&<p className="text-xs text-slate-600">{t("บางคำสั่งยังไม่เปิดสำหรับสาขานี้","Some actions are disabled for this branch.")}</p>}
    </div>
    <div ref={adjustTrigger} className="sr-only focus-within:not-sr-only"><RwBranchStockAdjustment portrait th={th} enabled={stock&&!refreshing} branchId={branchId} products={products} preferred={selected} onCommitted={(id,quantity,cost)=>setOverrides(old=>({...old,[id]:{quantity,cost}}))} triggerClassName={tab==="home"?tile+" bg-gradient-to-br from-orange-500 to-orange-700":"min-h-12 w-full rounded-xl bg-teal-700 px-3 font-bold text-white disabled:opacity-50"} triggerContent={tab==="home"?tileContent("adjust",t("เพิ่ม/ตัดสต๊อก","Adjust stock"),t("ปรับยอดสินค้า","Change balance")):t("เพิ่ม/ตัดสต๊อก","Adjust stock")}/></div>
    <nav aria-label={t("เมนูสต๊อก","Stock navigation")} className="fixed inset-x-0 bottom-0 z-30 mx-auto grid max-w-2xl grid-cols-5 gap-1 rounded-t-2xl bg-[#082b79] px-2 pt-2 pb-[max(.5rem,env(safe-area-inset-bottom))] text-white shadow-lg">
      {nav.map(item=><button key={item.key} type="button" aria-current={tab===item.key?"page":undefined} onClick={()=>go(item.key)} className={"flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-semibold "+(tab===item.key?"bg-white text-blue-800":"text-white")}>{icon(item.icon,23)}<span>{item.label}</span></button>)}
    </nav>
  </main>;
}
