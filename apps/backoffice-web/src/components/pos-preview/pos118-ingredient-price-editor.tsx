"use client";
import {useEffect,useState} from "react";
export function Pos118IngredientPriceEditor({ingredientId}:{ingredientId:string}){
 const [value,setValue]=useState(""),[ready,setReady]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 useEffect(()=>{let live=true;setReady(false);fetch("/api/pos/pos118-ingredient-prices?id="+encodeURIComponent(ingredientId),{cache:"no-store"}).then(async r=>{const b=await r.json();if(live&&r.ok){setValue(b.data.price_satang==null?"":(b.data.price_satang/100).toFixed(2));setReady(true);}}).catch(()=>{});return()=>{live=false;};},[ingredientId]);
 async function save(){
  if(busy||!ready)return;
  if(!/^\d{1,5}(?:\.\d{1,2})?$/.test(value)){setMessage("ระบุราคา 0 บาทขึ้นไป ไม่เกิน 2 ทศนิยม");return;}
  setBusy(true);setMessage("");
  try{const r=await fetch("/api/pos/pos118-ingredient-prices",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:ingredientId,price_satang:Math.round(Number(value)*100)})});const b=await r.json();if(!r.ok)throw new Error(b?.error?.message??"บันทึกไม่สำเร็จ");setMessage("บันทึกแล้ว");}catch(e){setMessage(e instanceof Error?e.message:"บันทึกไม่สำเร็จ");}finally{setBusy(false);}
 }
 if(!ready)return null;
 return <div className="mt-2 flex flex-wrap items-center gap-2"><label className="text-xs">ราคาเพิ่ม (บาท) <input aria-label="ราคาเพิ่มต่อหน่วย" className="w-24 rounded border border-slate-300 p-2" inputMode="decimal" value={value} onChange={e=>setValue(e.target.value)} disabled={busy}/></label><button type="button" className="rounded border border-blue-400 p-2 text-blue-800" onClick={()=>void save()} disabled={busy}>บันทึก</button>{message?<span role="status" className="text-xs">{message}</span>:null}</div>;
}
