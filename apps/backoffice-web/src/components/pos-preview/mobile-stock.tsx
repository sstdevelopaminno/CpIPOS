"use client";

import { useState, useTransition, useMemo, useEffect } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { RwProductPopup, type RwCatalogEditorItem } from "./rw-product-popup";
import { RwMobileBarcodeCamera } from "./rw-mobile-barcode-camera";
import { RwBranchStockAdjustment, type RwStockChoice } from "./rw-branch-stock-adjustment";
import { rwStockSearch } from "@/lib/retail-wholesale/stock-toolbar";
import { normalizeProductSku, isValidProductSku } from "@/lib/product-sku";

type Product = RwStockChoice & RwCatalogEditorItem;
type Props = {
  th:boolean; branchId:string; branchName:string; catalog:boolean; stock:boolean;
  categories:{name:string;productCount:number}[]; units:string[]|null; products:Product[];
};

export function MobileStock({th,branchId,branchName,catalog,stock,categories,units,products:serverProducts}:Props) {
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
  const matches = useMemo(()=>rwStockSearch(products,query),[products,query]);
  const selected = products.find(p=>p.id===picked) ?? matches.exact;
  const items = selected ? [selected] : matches.items;
  const initialSku = !selected && isValidProductSku(scan) ? scan : "";
  function change(value:string,scanned=false) {
    setQuery(value);
    setScan(scanned ? normalizeProductSku(value) : "");
    setPicked("");
  }
  return <main className="mx-auto w-full min-w-0 max-w-2xl space-y-4 px-4 pt-5 pb-[calc(2rem+env(safe-area-inset-bottom))] sm:px-6">
    <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#0f2a4a] p-4 text-white">
      <div className="flex min-w-0 items-center gap-3">
        <Image src="/icons/cpipos-browser-icon.png" alt="CpiPOS" width={48} height={48} className="shrink-0 rounded-xl bg-white" />
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-teal-100">{t("สาขา","Branch")}: {branchName} · {products.length.toLocaleString()} {t("รายการ","items")}</p>
        <p className="text-xs font-bold tracking-wide text-blue-100">CpiPOS STOCK</p>
        <h1 className="text-xl font-bold">{t("สินค้าและสต๊อก","Inventory")}</h1>
      </div>
      </div>
      <button type="button" disabled={refreshing} className="min-h-11 shrink-0 rounded-xl border bg-white px-3 text-sm font-bold text-blue-700"
        onClick={()=>refresh(()=>router.refresh())}>{refreshing?"…":t("รีเฟรช","Refresh")}</button>
    </header>
    <section className="min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex gap-2">
        <input type="search" autoComplete="off" value={query} onChange={e=>change(e.target.value)}
          placeholder={t("ชื่อสินค้า หรือบาร์โค้ด","Name or barcode")} aria-label={t("ค้นหาสินค้า","Search products")}
          className="min-h-12 min-w-0 flex-1 rounded-xl border border-slate-300 px-3 text-base"/>
        {(query||picked)&&<button type="button" className="px-2 text-sm font-bold text-blue-700" onClick={()=>change("")}>{t("ล้าง","Clear")}</button>}
      </div>
      <RwMobileBarcodeCamera key={camera} th={th} disabled={refreshing} onScan={value=>change(value,true)}/>
      {selected && <div role="status" className="rounded-xl bg-teal-50 p-3 text-teal-950">
        <strong className="block break-words">{selected.name}</strong>
        <span className="break-all text-sm">{selected.sku}</span>
        <p className="mt-1 font-bold">{t("คงเหลือ","On hand")} {selected.stock_on_hand_units??"—"} {selected.sell_unit}</p>
      </div>}
      {query.trim()&&!items.length&&<p role="status" className="text-sm text-amber-800">{t("ไม่พบสินค้าในสาขานี้","No product in this branch")}</p>}
      <div className="grid min-w-0 gap-2 sm:grid-cols-2" onClickCapture={event=>{
        if(event.target instanceof Element && event.target.closest("button") && event.currentTarget.contains(event.target)) setCamera(x=>x+1);
      }}>
        <RwBranchStockAdjustment portrait th={th} enabled={stock&&!refreshing} branchId={branchId} products={products} preferred={selected} onCommitted={(id,quantity,cost)=>setOverrides(old=>({...old,[id]:{quantity,cost}}))}/>
        {selected&&<RwProductPopup key={selected.id} portrait th={th} enabled={catalog&&!refreshing} branchId={branchId} categories={categories}
          unitOptions={units} product={selected} buttonLabel={t("แก้ไขข้อมูลสินค้าเดิม","Edit existing product")}/>}
        <RwProductPopup portrait th={th} enabled={catalog&&!refreshing} branchId={branchId} categories={categories}
          unitOptions={units} initialSku={initialSku} onFindExisting={value=>{change(value);refresh(()=>router.refresh());}} buttonLabel={t("+ เพิ่มสินค้าและถ่ายรูป","+ Add product and photo")}/>
      </div>
      {selected&&stock&&<p className="rounded-lg bg-teal-50 p-3 text-sm text-teal-950">{t("กรอกจำนวนผิด? เลือกเพิ่ม/ตัดสต๊อกเพื่อบันทึกส่วนต่างจากยอดจริง โดยไม่ลบประวัติเดิม","Wrong quantity? Use Adjust stock to record the difference without deleting history.")}</p>}
      {!query.trim()&&<p className="py-3 text-center text-sm text-slate-600">{t("สแกนหรือค้นหาสินค้าเพื่อแก้ไขข้อมูลและยอดสต๊อก","Scan or search to edit product details and stock.")}</p>}
      {(!stock||!catalog)&&<p className="text-xs text-slate-600">{t("บางคำสั่งยังไม่เปิดสำหรับสาขานี้","Some actions are disabled for this branch.")}</p>}
    </section>
    {!selected&&query.trim()&&items.length>0&&<section>
      <h2 className="mb-2 text-sm font-bold text-slate-600">{t("ผลการค้นหา","Matches")}</h2>
      <div className="divide-y rounded-2xl border bg-white">
        {items.map(p=><button type="button" key={p.id} onClick={event=>{event.currentTarget.closest("main")?.scrollIntoView({block:"start"});setPicked(p.id);setCamera(x=>x+1);}}
          className="flex min-h-16 w-full items-center justify-between gap-3 p-3 text-left">
          <span className="min-w-0 break-words font-semibold">{p.name}<small className="block break-all font-normal text-slate-500">{p.sku}</small></span>
          <span className="shrink-0 text-right font-bold tabular-nums text-teal-800">{p.stock_on_hand_units??"—"}<small className="block font-normal">{p.sell_unit}</small></span>
        </button>)}
      </div>
    </section>}
  </main>;
}
