"use client";
import {useState,useRef} from "react";
import type {LiveRwRule} from "@/lib/retail-wholesale/live-checkout";
const endpoint="/api/pos/rw-checkout/live";
const money=(n:number)=>(n/100).toFixed(2);
export function RwLiveQuotePanel(){
 const [sku,setSku]=useState(""),[qty,setQty]=useState("1"),[unit,setUnit]=useState<"piece"|"pack"|"carton">("piece"),[mode,setMode]=useState<"retail"|"wholesale">("retail"),[result,setResult]=useState<{name:string;total:number;vat:number}|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const running=useRef(false);
 async function quote(){
  if(running.current)return;running.current=true;setBusy(true);setError("");setResult(null);
  try{
   const p=await fetch(endpoint+"?view=product&sku="+encodeURIComponent(sku.trim()),{cache:"no-store",signal:AbortSignal.timeout(10000)});const j=await p.json();
   if(!p.ok||!j.data)throw new Error("RW_LIVE_PRODUCT_UNAVAILABLE");
   const rule=j.data as LiveRwRule;
   const q=await fetch(endpoint+"?view=quote",{method:"POST",headers:{"Content-Type":"application/json"},cache:"no-store",signal:AbortSignal.timeout(10000),body:JSON.stringify({priceMode:mode,lines:[{productId:rule.id,revision:rule.revision,unit,quantity:Number(qty)}]})});
   const x=await q.json();if(!q.ok||x.data?.readOnly!==true||x.data?.checkoutEnabled!==false||!Number.isSafeInteger(x.data?.fiscal?.grandTotalMinor)||!Number.isSafeInteger(x.data?.fiscal?.vatMinor))throw new Error(x.error?.code??"RW_LIVE_QUOTE_UNAVAILABLE");
   setResult({name:rule.name,total:x.data.fiscal.grandTotalMinor,vat:x.data.fiscal.vatMinor});
  }catch(e){setError(e instanceof Error?e.message:"RW_LIVE_QUOTE_UNAVAILABLE");}finally{running.current=false;setBusy(false);}
 }
 function reset(){setResult(null);setError("");}
 return <details className="absolute right-3 top-3 z-30 max-w-sm rounded border bg-white p-2 text-sm text-slate-900 shadow">
  <summary className="cursor-pointer font-semibold">RW ตรวจราคาจากข้อมูลจริง (อ่านอย่างเดียว)</summary>
  <p className="my-2 text-xs">ไม่ใช่การชำระเงิน ไม่เพิ่มรายการในตะกร้าเดิม และไม่ตัดสต๊อก</p>
  <form className="grid gap-2" onSubmit={e=>{e.preventDefault();void quote();}}>
   <fieldset disabled={busy} className="grid gap-2">
    <label>SKU <input className="w-full rounded border p-1" required maxLength={100} value={sku} onChange={e=>{reset();setSku(e.target.value);}}/></label>
    <label>จำนวน <input className="w-full rounded border p-1" required type="number" min="1" max="999999999" step="1" value={qty} onChange={e=>{reset();setQty(e.target.value);}}/></label>
    <label>หน่วย <select className="rounded border p-1" value={unit} onChange={e=>{reset();setUnit(e.target.value as typeof unit);}}><option value="piece">ชิ้น</option><option value="pack">แพ็ก</option><option value="carton">ลัง</option></select></label>
    <label>ราคา <select className="rounded border p-1" value={mode} onChange={e=>{reset();setMode(e.target.value as typeof mode);}}><option value="retail">ปลีก</option><option value="wholesale">ส่ง</option></select></label>
    <button type="submit" className="rounded bg-blue-700 px-2 py-1 text-white disabled:opacity-50">{busy?"ตรวจสอบ…":"ตรวจสอบราคา"}</button>
   </fieldset>
  </form>
  {result&&<p role="status" className="mt-2">{result.name} · ยอดประเมิน {money(result.total)} บาท · VAT {money(result.vat)} บาท</p>}
  {error&&<p role="alert" className="mt-2 text-red-800">ตรวจสอบราคาไม่ได้: {error}</p>}
 </details>;
}
