"use client";
import {useState} from "react";
import {quoteIngredientPortions} from "@/lib/pos/pos118-ingredient-portions";
import type {Pos118IngredientRateRow} from "@/lib/pos/pos118-ingredient-rate-policy";

type Picked = {priceKind:"regular"|"special";quantity:number;primaryIngredientId:string;selections:{ingredientId:string;portions:number}[];
  unitPrice:number;note:string|null;displayNotes:string};
export function Pos118PricedPortionsPicker({product,rates,quantity:initialQuantity,onConfirm,onCancel}:{
  product:{id:string;name:string;price:number;special_price?:number|null};rates:Pos118IngredientRateRow[];
  quantity:number;onConfirm:(selection:Picked)=>void;onCancel:()=>void;
}){
  const [priceKind,setPriceKind]=useState<"regular"|"special">("regular");
  const [primary,setPrimary]=useState("");
  const [counts,setCounts]=useState<Record<string,number>>({});
  const [quantity,setQuantity]=useState(Math.max(1,Math.min(999,initialQuantity)));
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const selections=rates.filter(r=>(counts[r.ingredientId]??0)>0).map(r=>({ingredientId:r.ingredientId,portions:counts[r.ingredientId]}));
  let quote:ReturnType<typeof quoteIngredientPortions>|null=null;
  try{if(primary)quote=quoteIngredientPortions({basePriceSatang:Math.round(Number(priceKind==="special"?product.special_price:product.price)*100),itemQuantity:quantity,
    primaryIngredientId:primary,selections,catalog:rates.map(r=>({ingredientId:r.ingredientId,quantityPerPortionMilliUnits:1000,extraPriceSatang:r.rateSatang}))});}
  catch{/* Unconfigured extra or invalid selection must not be confirmed. */}
  function choosePrimary(id:string){setPrimary(id);setCounts(current=>({[id]:Math.max(1,current[id]??1)}));setError("");}
  function change(id:string,delta:number){
    if(!primary||busy)return;
    setCounts(current=>({...current,[id]:Math.max(id===primary?1:0,Math.min(999,(current[id]??0)+delta))}));setError("");
  }
  async function confirm(){
    if(busy||!quote||!primary||rates.length!==7)return;
    setBusy(true);setError("");
    try{
      const response=await fetch("/api/pos/ingredient-portions/quote",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({productId:product.id,priceKind,itemQuantity:quantity,primaryIngredientId:primary,selections,claimedUnitPriceSatang:quote.unitPriceSatang})});
      const payload=await response.json().catch(()=>null);
      const checked=payload?.data?.quote;
      if(!response.ok||checked?.productId!==product.id||checked?.priceKind!==priceKind||checked?.primaryIngredientId!==primary||
        Number(checked?.unitPriceSatang)!==quote.unitPriceSatang||Number(checked?.lineTotalSatang)!==quote.lineTotalSatang){
        throw new Error("ราคา/วัตถุดิบไม่ตรงกับระบบ กรุณาปิดและเลือกใหม่");
      }
      const display=selections.slice().sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId)).map(s=>rates.find(r=>r.ingredientId===s.ingredientId)!.name+" x"+s.portions).join(", ");
      onConfirm({priceKind,quantity,primaryIngredientId:primary,selections,unitPrice:quote.unitPriceSatang/100,note:note.trim()||null,
        displayNotes:display+(note.trim()?" | "+note.trim():"")});
    }catch(e){setError(e instanceof Error?e.message:"ไม่สามารถตรวจสอบราคากับระบบได้");}
    finally{setBusy(false);}
  }
  const money=(satang:number)=> (satang/100).toLocaleString("th-TH",{style:"currency",currency:"THB"});
  return <section className="posui-payment-receipt-card">
    <p className="text-sm font-semibold">เลือกเส้นชุดแรกในราคาขาย จากนั้นเพิ่มแต่ละชนิดตามราคาที่ร้านกำหนด</p>
    <div className="mt-2 flex flex-wrap gap-2">
      <button type="button" className="posui-btn" aria-pressed={priceKind==="regular"} disabled={busy} onClick={()=>setPriceKind("regular")}>ปกติ {money(Math.round(product.price*100))}</button>
      {typeof product.special_price==="number"&&Number.isFinite(product.special_price)?<button type="button" className="posui-btn" aria-pressed={priceKind==="special"} disabled={busy} onClick={()=>setPriceKind("special")}>พิเศษ {money(Math.round(product.special_price*100))}</button>:null}
    </div>
    <div className="mt-3 grid gap-2">
      {rates.map(rate=><div key={rate.ingredientId} className="flex flex-wrap items-center gap-2 rounded-xl border p-2">
        <button type="button" className="posui-btn min-w-[130px]" aria-pressed={primary===rate.ingredientId} disabled={busy} onClick={()=>choosePrimary(rate.ingredientId)}>
          {rate.name}{primary===rate.ingredientId?" ✓":""}
        </button>
        <span className="flex-1 text-xs">{primary===rate.ingredientId?"รวมชุดแรก · ":""}{rate.rateSatang===null?"ยังไม่ตั้งราคาเพิ่ม":"เพิ่ม "+money(rate.rateSatang)+"/ชุด"}</span>
        <button type="button" className="posui-btn" disabled={busy||!primary||(counts[rate.ingredientId]??0)<=(primary===rate.ingredientId?1:0)} onClick={()=>change(rate.ingredientId,-1)}>−</button>
        <strong>{counts[rate.ingredientId]??0}</strong>
        <button type="button" className="posui-btn" disabled={busy||!primary||rate.rateSatang===null} onClick={()=>change(rate.ingredientId,1)}>+</button>
      </div>)}
    </div>
    <div className="mt-3 flex items-center gap-3"><span>จำนวนชาม</span>
      <button type="button" className="posui-btn" disabled={busy||quantity<=1} onClick={()=>setQuantity(q=>q-1)}>−</button><strong>{quantity}</strong>
      <button type="button" className="posui-btn" disabled={busy||quantity>=999} onClick={()=>setQuantity(q=>q+1)}>+</button></div>
    <label className="mt-3 grid gap-1">รายละเอียดเพิ่มเติม<textarea className="rounded-lg border p-2" rows={3} value={note} maxLength={140} disabled={busy} onChange={e=>setNote(e.target.value)}/></label>
    {error?<p role="alert" className="mt-2 text-red-700">{error}</p>:null}
    <p className="mt-3 font-bold text-orange-700">{quote?money(quote.unitPriceSatang)+" / ชาม · รวม "+money(quote.lineTotalSatang):"กรุณาเลือกเส้นชุดแรก"}</p>
    <div className="posui-payment-modal__actions"><button type="button" className="posui-btn" disabled={busy} onClick={onCancel}>ยกเลิก</button>
      <button type="button" className="posui-btn posui-btn--primary" disabled={busy||!quote||rates.length!==7} onClick={()=>void confirm()}>{busy?"ตรวจราคา…":"เพิ่มลงตะกร้า"}</button></div>
  </section>;
}
