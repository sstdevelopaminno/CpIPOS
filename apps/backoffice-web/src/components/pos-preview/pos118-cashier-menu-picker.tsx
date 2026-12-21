"use client";

import { useEffect, useRef, useState } from "react";
import { runPos118PriceRequest } from "@/lib/pos118/ingredient-price-editor-model";
import { changePos118Choice } from "@/lib/pos118/ingredient-choice-model";
import { parseCatalog, buildQuoteRequest, parseQuote, type Context, type Catalog, type Pick, type Quote } from "@/lib/pos118/cashier-quote-model";

type Props = Context & { quantity: number; onCancel: () => void; onQuote: (quote: Quote) => void; onUnconfigured: () => void };
const route="/api/pos/pos118-cashier-menu";
const money=(satang:number)=>(satang/100).toFixed(2);
// REVIEW ONLY: not mounted into the shared cashier. onQuote is a preview callback,
// not cart/order/stock authority; checkout must recompute inside its transaction.
export function Pos118CashierMenuPicker(props: Props) {
  return <Picker key={[props.product_id,props.order_type,props.price_kind,props.quantity].join(":")} {...props}/>;
}
function Picker({product_id,order_type,price_kind,quantity,onCancel,onQuote,onUnconfigured}:Props) {
  const [catalog,setCatalog]=useState<Catalog|null>(null);
  const [picks,setPicks]=useState<Pick[]>([]);
  const [attempt,setAttempt]=useState(0);
  const [status,setStatus]=useState<"loading"|"ready"|"quoting"|"done"|"error">("loading");
  const requestRef=useRef<AbortController|null>(null);
  const id=product_id.toLowerCase();
  useEffect(()=>{
    const controller=new AbortController(); let live=true;
    requestRef.current=controller; setStatus("loading"); setPicks([]); setCatalog(null);
    const context={product_id:id,order_type,price_kind};
    void runPos118PriceRequest(async signal=>{
      const response=await fetch(route+"?"+new URLSearchParams(context),{credentials:"same-origin",cache:"no-store",signal});
      if(!response.ok) throw new Error("catalog_unavailable");
      const b=await response.json(); if(b?.error!==null) throw new Error("catalog_unavailable");
      return parseCatalog(b.data,context);
    },controller).then(c=>{if(live){setCatalog(c);setStatus("ready");}}).catch(()=>{if(live)setStatus("error");}).finally(()=>{if(requestRef.current===controller) requestRef.current=null;});
    return ()=>{live=false;controller.abort();requestRef.current?.abort();requestRef.current=null;};
  },[id,order_type,price_kind,attempt]);
  const quote=catalog?buildQuoteRequest(catalog,quantity,picks):null;
  async function confirm() {
    if(status!=="ready" || !quote || requestRef.current) return;
    const controller=new AbortController(); requestRef.current=controller; setStatus("quoting");
    try {
      const result=await runPos118PriceRequest(async signal=>{
        const r=await fetch(route,{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",cache:"no-store",body:JSON.stringify(quote),signal});
        if(!r.ok) throw new Error("quote_unavailable");
        const b=await r.json(); if(b?.error!==null) throw new Error("quote_unavailable");
        return parseQuote(b.data,quote);
      },controller);
      if(!controller.signal.aborted && requestRef.current===controller) { setStatus("done"); onQuote(result); }
    } catch { if(requestRef.current===controller) setStatus("error"); }
    finally { if(requestRef.current===controller)requestRef.current=null; }
  }
  return <section aria-label="ตัวเลือกวัตถุดิบเมนู" className="space-y-3">
    {status==="loading" && <p role="status">กำลังตรวจสอบเมนู...</p>}
    {status==="error" && <div role="alert">ตรวจสอบราคาไม่ได้หรือราคาเปลี่ยน <button type="button" onClick={()=>setAttempt(n=>n+1)}>อ่านค่าล่าสุด</button></div>}
    {catalog && status!=="error" && <>
      {catalog.selection_mode===null ? <p>เมนูนี้ยังไม่ได้กำหนดตัวเลือก ให้ใช้เมนูเดิม</p> : <>
        <p>{catalog.selection_mode==="required"?"ต้องเลือกอย่างน้อย 1 ส่วน":catalog.selection_mode==="optional"?"เลือกหรือไม่เลือกก็ได้":"เมนูนี้ไม่ต้องเลือกวัตถุดิบ"}</p>
        {catalog.choices.length>0 && <p>ส่วนแรกอยู่ในราคาอาหารแล้ว</p>}
        {catalog.choices.map(a=>{
          const n=picks.find(p=>p.ingredient_id===a.ingredient_id)?.quantity??0;
          return <div key={a.ingredient_id} className="flex items-center justify-between gap-2 border-b py-2">
            <div><p>{a.name}</p><p>{a.price_satang===null?"ยังไม่ตั้งราคาเพิ่ม":"เพิ่ม "+money(a.price_satang)+" บาท/ส่วน"}</p></div>
            <div className="flex items-center gap-3">
              <button type="button" aria-label={"ลด "+a.name} disabled={status!=="ready"||n===0} onClick={()=>setPicks(p=>changePos118Choice(p,catalog.choices,a.ingredient_id,-1))}>−</button>
              <span aria-live="polite">{n}</span>
              <button type="button" aria-label={"เพิ่ม "+a.name} disabled={status!=="ready"||n>=99} onClick={()=>setPicks(p=>changePos118Choice(p,catalog.choices,a.ingredient_id,1))}>+</button>
            </div>
          </div>;
        })}
        <p aria-live="polite">{quote?"ราคาประเมิน "+money(quote.expected_unit_satang*quantity)+" บาท ("+quantity+" รายการ)":"ตรวจสอบตัวเลือกหรือราคาเพิ่มก่อนยืนยัน"}</p>
      </>}
    </>}
    <div className="flex justify-end gap-3">
      <button type="button" onClick={()=>{requestRef.current?.abort();requestRef.current=null;onCancel();}}>ยกเลิก</button>
      {catalog?.selection_mode===null && status==="ready" ?
        <button type="button" onClick={()=>{setStatus("done");onUnconfigured();}}>ใช้เมนูเดิม</button> :
        <button type="button" disabled={status!=="ready"||!quote} onClick={()=>void confirm()}>{status==="quoting"?"กำลังตรวจสอบราคา...":"ยืนยันและตรวจสอบราคา"}</button>}
    </div>
  </section>;
}
