"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { authoritativeRestaurantQuote, type RestaurantLinkedChoice } from "@/lib/custom-restaurant/sale-choice";
import { selectionKey, type RestaurantCartMeta, type RestaurantSelection, type RestaurantTicketPreview } from "@/lib/custom-restaurant/cashier-cart";

type Catalog = { productId:string; name:string; normalPriceSatang:number; specialPriceSatang:number|null;
  linked: (RestaurantLinkedChoice & { sortOrder:number; imageUrl:string|null })[] };
const money=(satang:number)=>"฿"+(satang/100).toFixed(2);
export function RestaurantChoiceDialog({product,orderType,quantity,initial,onClose,onConfirm}:{
  product:{id:string;name:string}; orderType:"dine_in"|"takeaway";quantity:number;initial?:RestaurantCartMeta;
  onClose:()=>void;onConfirm:(meta:RestaurantCartMeta,qty:number)=>void;
}){
  const [catalog,setCatalog]=useState<Catalog|null>(null);
  const [error,setError]=useState("");
  const [reload,setReload]=useState(0);
  const [priceKind,setPriceKind]=useState<RestaurantSelection["priceKind"]>(initial?.selection.priceKind??"normal");
  const [included,setIncluded]=useState<string|null>(initial?.selection.includedIngredientId??null);
  const [extras,setExtras]=useState(initial?.selection.extraPortions??[]);
  const [note,setNote]=useState(initial?.note??"");
  const [qty,setQty]=useState(quantity);
  useEffect(()=>{
    const controller=new AbortController();
    let live=true;
    setCatalog(null);setError("");
    void fetch("/api/pos/custom-restaurant/choices?product_id="+encodeURIComponent(product.id)+"&order_type="+orderType,
      {cache:"no-store",signal:controller.signal}).then(async res=>{
        const body=await res.json();
        if(!res.ok||body.error||body.data?.productId!==product.id||!Array.isArray(body.data?.linked))throw new Error("โหลดตัวเลือกอาหารไม่สำเร็จ");
        if(live)setCatalog(body.data);
      }).catch(()=>{if(live)setError("โหลดตัวเลือกอาหารไม่สำเร็จ กรุณาลองใหม่");});
    return ()=>{live=false;controller.abort();};
  },[product.id,orderType,reload]);
  const selection:RestaurantSelection={priceKind,includedIngredientId:included,extraPortions:extras};
  const historical=Boolean(initial && selectionKey(selection)===selectionKey(initial.selection));
  let quote:RestaurantCartMeta["expectedQuote"]|null=null;
  if(catalog){
    try{quote=historical&&initial?initial.expectedQuote:authoritativeRestaurantQuote({choice:{productId:product.id,orderType,...selection},
      normalPriceSatang:catalog.normalPriceSatang,specialPriceSatang:catalog.specialPriceSatang,linked:catalog.linked});}catch{/* selection incomplete */}
  }
  const extraCount=extras.reduce((sum,x)=>sum+x.quantity,0);
  function adjustExtra(id:string,delta:number){
    setExtras(previous=>{
      const old=previous.find(x=>x.ingredientId===id)?.quantity??0;
      const next=old+delta;
      if(next<0||previous.reduce((sum,x)=>sum+x.quantity,0)+delta>10)return previous;
      return [...previous.filter(x=>x.ingredientId!==id),...(next?[{ingredientId:id,quantity:next}]:[])];
    });
  }
  return <div className="posui-payment-modal-backdrop" role="dialog" aria-modal="true" aria-label="เลือกอาหาร">
    <section className="posui-payment-modal posui-payment-modal--review">
      <header className="posui-payment-modal__header"><h3>{product.name}</h3><button type="button" className="posui-btn" onClick={onClose}>ปิด</button></header>
      <div className="posui-payment-receipt-card max-h-[65dvh] overflow-y-auto">
        {error?<p role="alert">{error} <button type="button" className="posui-btn" onClick={()=>setReload(x=>x+1)}>ลองใหม่</button></p>:!catalog?<p role="status">กำลังโหลดตัวเลือก...</p>:<>
          <div className="grid gap-2 sm:grid-cols-2">
            <button type="button" className={"posui-btn min-h-[48px] "+(priceKind==="normal"?"ring-2 ring-orange-500":"")} aria-pressed={priceKind==="normal"} onClick={()=>setPriceKind("normal")}>ปกติ {money(catalog.normalPriceSatang)}</button>
            {catalog.specialPriceSatang!==null?<button type="button" className={"posui-btn min-h-[48px] "+(priceKind==="special"?"ring-2 ring-orange-500":"")} aria-pressed={priceKind==="special"} onClick={()=>setPriceKind("special")}>พิเศษ {money(catalog.specialPriceSatang)}</button>:null}
          </div>
          {catalog.linked.length>0?<><h4 className="mt-4 font-bold">เลือกเส้นแรก (รวมในราคา)</h4>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {catalog.linked.map(item=><button type="button" key={item.ingredientId}
                className={"min-h-[55px] rounded-xl border p-2 font-bold text-left "+(included===item.ingredientId?"border-orange-600 bg-orange-50 ring-1 ring-orange-400":"border-slate-300 bg-white")}
                aria-pressed={included===item.ingredientId} onClick={()=>setIncluded(item.ingredientId)}>
                {item.imageUrl?<Image src={item.imageUrl} alt="" width={64} height={64} unoptimized className="mb-1 h-14 w-14 rounded-lg object-cover"/>:null}{item.name}</button>)}
            </div>
            <h4 className="mt-4 font-bold">เพิ่มวัตถุดิบ (คิดราคาอัตโนมัติ)</h4>
            <div className="mt-2 grid gap-2">
              {catalog.linked.map(item=>{
                const amount=extras.find(x=>x.ingredientId===item.ingredientId)?.quantity??0;
                return <div key={item.ingredientId} className="flex items-center gap-2 rounded-xl border p-2">
                  <div className="min-w-0 flex-1"><b>{item.name}</b><div className="text-sm">{item.extraPortionPriceSatang===null?"ยังไม่ตั้งราคา":"+"+money(item.extraPortionPriceSatang)+"/ส่วน"}</div></div>
                  <button type="button" className="posui-btn min-h-[44px]" disabled={amount===0} aria-label={"ลด "+item.name} onClick={()=>adjustExtra(item.ingredientId,-1)}>−</button>
                  <strong className="min-w-5 text-center">{amount}</strong>
                  <button type="button" className="posui-btn min-h-[44px]" disabled={!included||extraCount>=10||item.extraPortionPriceSatang===null} aria-label={"เพิ่ม "+item.name} onClick={()=>adjustExtra(item.ingredientId,1)}>+</button>
                </div>;
              })}
            </div>
            </>:null}
          {historical?<p className="mt-2 text-sm">ใช้ราคาที่บันทึกไว้ในรายการเดิม</p>:null}
          <label className="mt-4 block font-bold">หมายเหตุ<textarea className="mt-1 block w-full rounded-lg border p-2" rows={2} maxLength={500} placeholder="ไม่ใส่ผัก, แยกน้ำ..." value={note} onChange={e=>setNote(e.target.value)}/></label>
          <div className="mt-3 flex items-center justify-between"><b>จำนวนชาม / รายการ</b><div className="flex items-center gap-3">
            <button type="button" className="posui-btn min-h-[44px]" disabled={qty<=1} onClick={()=>setQty(x=>x-1)}>−</button><strong>{qty}</strong>
            <button type="button" className="posui-btn min-h-[44px]" disabled={qty>=999} onClick={()=>setQty(x=>x+1)}>+</button></div></div>
        </>}
      </div>
      <footer className="posui-payment-modal__actions">
        <strong>{quote?"รวม "+money(quote.unitPriceSatang*qty):"เลือกตัวเลือกให้ครบ"}</strong>
        <button type="button" className="posui-btn posui-btn--primary" disabled={!quote} onClick={()=>quote&&onConfirm({selection,expectedQuote:quote,note:note.trim()},qty)}>{initial?"บันทึกการแก้ไข":"เพิ่มลงตะกร้า"}</button>
      </footer>
    </section>
  </div>;
}
export function RestaurantFoodTicketDialog({preview,busy,error,onClose,onConfirm,onRefresh,onInspect}:{
  preview:RestaurantTicketPreview;busy:boolean;error:string;onClose:()=>void;onConfirm:()=>void;onRefresh:()=>void;onInspect:(action:"paper_verified"|"reprint")=>void;
}){
  const sections=[{label:"ยกเลิก / ลดจำนวน",rows:preview.delta.cancellations},{label:"สั่งเพิ่ม",rows:preview.delta.additions}];
  const hasChanges=sections.some(s=>s.rows.length>0);
  return <div className="posui-payment-modal-backdrop" role="dialog" aria-modal="true" aria-label="ยืนยันใบรายการอาหาร">
    <section className="posui-payment-modal posui-payment-modal--review">
      <header className="posui-payment-modal__header"><h3>ใบรายการอาหาร</h3><button type="button" className="posui-btn" disabled={busy} onClick={onClose}>ปิด</button></header>
      <div className="posui-payment-receipt-card max-h-[65dvh] overflow-y-auto">
        {sections.filter(s=>s.rows.length).map(s=><div key={s.label} className="mb-3"><h4 className="font-bold">{s.label}</h4>{s.rows.map(row=><div key={row.key} className="mt-2 rounded-lg border p-2">
          <strong>{row.quantity} × {row.name}{row.priceKind==="special"?" (พิเศษ)":""}</strong>
          {row.portions.map(p=><p key={p.ingredientId}>{p.name} × {p.quantity}</p>)}
          {row.note?<p>หมายเหตุ: {row.note}</p>:null}</div>)}</div>)}
        {!hasChanges?<p>ไม่มีรายการอาหารเปลี่ยนแปลง</p>:null}
        {preview.job_status?<p className="mt-3 text-sm">สถานะใบล่าสุด: {preview.job_status==="printed"?(preview.paper_verified?"ผู้จัดการตรวจสอบใบจริงแล้ว":"เครื่องตอบรับการพิมพ์"):["pending","printing","processing","retrying"].includes(preview.job_status)?"รอเครื่องพิมพ์":"ต้องตรวจใบจริงก่อนดำเนินการต่อ"}</p>:null}
        {preview.can_inspect?<div className="mt-3 rounded-lg border border-amber-500 p-3"><b>ตรวจใบจริงที่เครื่องพิมพ์ก่อน</b>
          <p className="text-sm">ยืนยันเฉพาะเมื่อได้ตรวจเครื่องและกระดาษจริงแล้ว</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="posui-btn min-h-[44px]" disabled={busy} onClick={()=>{if(window.confirm("ตรวจใบอาหารจริงแล้ว และรายการครบถ้วนใช่ไหม?"))onInspect("paper_verified");}}>พบใบอาหารครบแล้ว</button>
            <button type="button" className="posui-btn min-h-[44px]" disabled={busy} onClick={()=>{if(window.confirm("ตรวจแล้วว่าใบนี้ไม่ได้พิมพ์ออก และคิวเดิมหยุดแล้วใช่ไหม?"))onInspect("reprint");}}>ตรวจแล้วไม่ออก: พิมพ์ใหม่</button>
          </div></div>:preview.job_status==="failed"?<p className="text-sm">ให้เจ้าของหรือผู้จัดการเข้าตรวจสอบก่อนดำเนินการต่อ</p>:null}
        {error?<p role="alert" className="mt-2 text-red-700">{error}</p>:null}
      </div>
      <footer className="posui-payment-modal__actions">
        <button type="button" className="posui-btn" disabled={busy} onClick={onRefresh}>ตรวจสถานะ</button>
        <button type="button" className="posui-btn posui-btn--primary" disabled={busy||!preview.can_confirm||!hasChanges} onClick={onConfirm}>{busy?"กำลังดำเนินการ...":"ยืนยันพิมพ์ใบอาหาร"}</button>
      </footer>
    </section>
  </div>;
}
