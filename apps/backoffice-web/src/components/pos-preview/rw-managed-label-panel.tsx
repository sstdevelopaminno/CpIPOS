"use client";
import {useEffect,useRef,useState} from "react";
import type {LabelLine,LabelSettings} from "@/lib/retail-wholesale/label-print";
type Entry={bindingId:string;name:string;media:{id:string;paperWidth:number;paperHeight:number;dpi:203|300;mediaKind:string};runtime:string;ready:boolean};
type Registry={branchId:string;printers:Entry[]};
export function RwManagedLabelPanel({th,lines,settings,valid,onMedia,onManaged}:{th:boolean;lines:LabelLine[];settings:LabelSettings;valid:boolean;onMedia:(media:Entry["media"])=>void;onManaged:(active:boolean)=>void}){
 const t=(a:string,b:string)=>th?a:b;
 const [registry,setRegistry]=useState<Registry|null>(null),[selected,setSelected]=useState(""),[state,setState]=useState<"idle"|"sending"|"queued"|"unknown">("idle"),[message,setMessage]=useState("");
 const busy=useRef(false),intent=useRef<string|null>(null);
 useEffect(()=>{const controller=new AbortController();fetch("/api/pos/rw-labels/queue",{cache:"no-store",signal:controller.signal}).then(async r=>{
  if(!r.ok)return;const response=await r.json();
  if(controller.signal.aborted||!response.data||!Array.isArray(response.data.printers))return;
  setRegistry(response.data);onManaged(true);
 }).catch(()=>{});return()=>controller.abort();},[onManaged]);
 if(!registry)return null;
 const entry=registry.printers.find(x=>x.bindingId===selected);
 const matches=!!entry&&entry.media.paperWidth===settings.paperWidth&&entry.media.paperHeight===settings.paperHeight&&entry.media.dpi===settings.dpi;
 async function enqueue(){
  if(busy.current||!registry||!entry?.ready||!valid||!matches||state!=="idle")return;
  busy.current=true;setState("sending");
  try{
   const requestId=crypto.randomUUID();
   const body=JSON.stringify({requestId,branchId:registry.branchId,printerId:entry.bindingId,settings,items:lines.map(l=>({productId:l.product.id,copies:l.copies}))});
   // Persist unresolved intent before any network write, including dialog close/reload.
   const key="cpipos-label-local-unresolved:"+registry.branchId;
   if(sessionStorage.getItem(key)){setState("unknown");setMessage(t("มีคำขอเดิมที่ยังไม่ยืนยัน กรุณาตรวจคิวทดสอบก่อนส่งงานใหม่","Unresolved request exists. Check the rehearsal queue before sending another."));return;}
   sessionStorage.setItem(key,JSON.stringify({requestId,bindingId:entry.bindingId,createdAt:Date.now()}));intent.current=key;
   const response=await fetch("/api/pos/rw-labels/queue",{method:"POST",headers:{"content-type":"application/json"},body});
   const data=await response.json();
   if(!response.ok||data.data?.queued!==true||typeof data.data.batch_id!=="string")throw Error("unconfirmed");
   sessionStorage.removeItem(key);intent.current=null;setState("queued");
   setMessage(t("รับเข้าคิวทดสอบแล้ว ไม่ใช่หลักฐานว่าพิมพ์ออกจริง","Accepted into rehearsal queue, not physical print confirmation.")+" · "+data.data.batch_id);
  }catch{setState("unknown");setMessage(t("ผลส่งงานไม่แน่นอน ห้ามกดพิมพ์ซ้ำจนกว่าจะตรวจคิว","Submission outcome unknown. Do not print again until the queue is checked."));}
  finally{busy.current=false;}
 }
 return <section className="rounded-xl border border-blue-300 bg-blue-50 p-3 space-y-2">
  <h4 className="font-bold">{t("เครื่องพิมพ์สติกเกอร์ในระบบ — ทดสอบภายใน","Managed label printer — local rehearsal")}</h4>
  <label className="grid gap-1 text-sm">{t("เครื่องพิมพ์และโปรไฟล์กระดาษ","Printer and media profile")}
   <select className="rounded border bg-white p-2" value={selected} disabled={state!=="idle"} onChange={e=>{const id=e.target.value;setSelected(id);const x=registry.printers.find(p=>p.bindingId===id);if(x)onMedia(x.media);}}>
    <option value="">{t("เลือกเครื่องพิมพ์และขนาดกระดาษ","Select printer and media")}</option>
    {registry.printers.map(p=><option key={p.bindingId} value={p.bindingId}>{p.name} · {p.media.paperWidth} × {p.media.paperHeight} mm · {p.media.dpi} DPI · {p.media.mediaKind} · {p.ready?t("พร้อม","Ready"):t("ไม่พร้อม","Unavailable")}</option>)}
   </select>
  </label>
  {!registry.printers.length&&<p role="status" className="text-sm">{t("ยังไม่มีเครื่องพิมพ์สติกเกอร์ที่ลงทะเบียนสำหรับเครื่อง POS นี้","No dedicated label printer is registered for this POS.")}</p>}
  {entry&&!matches&&<p role="alert" className="text-sm text-red-800">{t("ขนาดกระดาษหรือ DPI ไม่ตรงโปรไฟล์ กรุณาเลือกโปรไฟล์ใหม่","Media dimensions or DPI differ from the selected profile.")}</p>}
  <button type="button" className="w-full rounded bg-blue-700 px-3 py-2 text-white font-bold disabled:opacity-50" disabled={!valid||!entry?.ready||!matches||state!=="idle"} onClick={()=>void enqueue()}>{state==="sending"?t("กำลังส่งคิว","Submitting"):t("ส่งงานเข้าคิวทดสอบในระบบ","Submit to local label queue")}</button>
  {message&&<p role="status" className="text-sm break-all">{message}</p>}
  <p className="text-xs">{t("ไม่เปิดหน้าต่างพิมพ์ภายนอก · ต้องมี Native Agent ที่รองรับจริง","No external print window · requires a capable native agent.")}</p>
 </section>;
}
