"use client";

import { useEffect, useState } from "react";
import { buildCustomerDisplayV2Channel, CUSTOMER_DISPLAY_V2_ENABLED_KEY, isIntegratedWindowsWebPos } from "@/lib/customer-display-v2";
import { customerDisplayOrientationCookie,customerDisplayOrientationCookieValue,readCustomerDisplayOrientation,parseCustomerDisplayOrientation,type CustomerDisplayOrientation,type DisplayPreferenceScope } from "@/lib/customer-display-orientation";
import type { Language } from "@/lib/i18n";
import {customerDisplayBrandingCookie,customerDisplayBrandingCookieValue,readCustomerDisplayBranding,parseCustomerDisplayBranding,type CustomerDisplayBranding} from "@/lib/customer-display-branding";

type Terminal = DisplayPreferenceScope & { id: string | null; code: string | null; branchName: string | null };
type DisplayStatus = { platform: "windows" | "android" | "browser"; available: boolean | null; active: boolean | null; count: number | null; allowed: boolean | null };
type DisplayWindow = Window & { CpiposMdm?: { diagnosticsJson?:()=>string }; CpIPOSDisplayStatus?: { available?:boolean; active?:boolean; count?:number }; chrome?: {webview?:{postMessage:(message:string)=>void}} };

function readDisplayStatus(): DisplayStatus {
 const w=window as DisplayWindow;
 if(isIntegratedWindowsWebPos()){
  const s=w.CpIPOSDisplayStatus;
  return {platform:"windows",available:s?.available??null,active:s?.active??null,count:s?.count??null,allowed:true};
 }
 if(w.CpiposMdm?.diagnosticsJson){
  try{
   const d=JSON.parse(w.CpiposMdm.diagnosticsJson()).displays;
   const s=w.CpIPOSDisplayStatus;
   return {platform:"android",available:typeof d?.secondary_display_available==="boolean"?d.secondary_display_available:null,active:s?.active??null,count:Number.isInteger(d?.display_count)?d.display_count:null,allowed:typeof d?.feature_enabled==="boolean"?d.feature_enabled:null};
  }catch{return {platform:"android",available:null,active:null,count:null,allowed:null};}
 }
 return {platform:"browser",available:null,active:null,count:null,allowed:null};
}

export function PosCustomerDisplayV2Setup({ lang,terminal }: { lang: Language;terminal:Terminal }) {
 const th=lang==="th",t=(a:string,b:string)=>th?a:b;
 const [status,setStatus]=useState<DisplayStatus|null>(null),[pairingCode,setPairingCode]=useState<string|null>(null),[expiresAt,setExpiresAt]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
 const [now,setNow]=useState(0);
 const [orientation,setOrientation]=useState<CustomerDisplayOrientation>("auto");
 const [orientationSaved,setOrientationSaved]=useState<CustomerDisplayOrientation>("auto");
 const [orientationNotice,setOrientationNotice]=useState("");
 const [previewPhase,setPreviewPhase]=useState("cart");
 const [dualPreview,setDualPreview]=useState(false);
 const preferenceKey=customerDisplayOrientationCookie(terminal);
 const brandingKey=customerDisplayBrandingCookie(terminal);
 const [branding,setBranding]=useState<CustomerDisplayBranding>("store");
 const [brandingNotice,setBrandingNotice]=useState("");
 useEffect(()=>{
  setBranding(readCustomerDisplayBranding(document.cookie,brandingKey));setBrandingNotice("");
 },[brandingKey]);
 function saveBranding(){
  if(!brandingKey)return;
  document.cookie=customerDisplayBrandingCookieValue(brandingKey,branding,window.location.protocol==="https:");
  if(readCustomerDisplayBranding(document.cookie,brandingKey)!==branding){setBrandingNotice(t("ไม่สามารถบันทึกการตั้งค่าโลโก้ได้","Unable to save display branding."));return;}
  setBrandingNotice(t("บันทึกแล้ว · กลับไปหน้าขายเพื่อซิงก์โลโก้จอที่ 2","Saved · return to the cashier to sync the second-screen logo."));
 }
 useEffect(()=>{
   const saved=readCustomerDisplayOrientation(document.cookie,preferenceKey);
   setOrientation(saved);setOrientationSaved(saved);setOrientationNotice("");
 },[preferenceKey]);
 function saveOrientation(){
   if(!preferenceKey)return;
   document.cookie=customerDisplayOrientationCookieValue(preferenceKey,orientation,window.location.protocol==="https:");
   const actual=readCustomerDisplayOrientation(document.cookie,preferenceKey);
   if(actual!==orientation){setOrientationNotice(t("ไม่สามารถบันทึกการตั้งค่าบนเครื่องนี้ได้","Unable to save on this terminal."));return;}
   setOrientationSaved(actual);setOrientationNotice(t("บันทึกบนเครื่องนี้แล้ว · จอลูกค้าจะอ่านค่าในการซิงก์รอบถัดไป","Saved on this terminal. The customer display reads it on its next sync."));
 }
 const bound=Boolean(terminal.id||terminal.code),channel=bound?buildCustomerDisplayV2Channel(terminal):null;
 useEffect(()=>{
  const update=()=>{setStatus(readDisplayStatus());setNow(Date.now());};update();
  const timer=window.setInterval(update,2000);
  window.addEventListener("focus",update);return()=>{window.clearInterval(timer);window.removeEventListener("focus",update);};
 },[]);
 const valid=!!pairingCode&&!!expiresAt&&Date.parse(expiresAt)>now;
 async function createPairing(){
  if(!channel||busy)return;setBusy(true);setError(null);setPairingCode(null);setExpiresAt(null);
  try{
   const response=await fetch("/api/pos/customer-display/pairings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({channel,mode:"v2_device"})});
   const body=await response.json() as {data?:{channel?:string;pairing_code?:string;expires_at?:string};error?:{message?:string}};
   if(!response.ok||!body.data?.pairing_code||body.data.channel!==channel||!body.data.expires_at)throw Error(body.error?.message??t("ไม่สามารถสร้างรหัสจับคู่ได้","Pairing failed"));
   window.localStorage.setItem(CUSTOMER_DISPLAY_V2_ENABLED_KEY, "1");
   setNow(Date.now());setPairingCode(body.data.pairing_code);setExpiresAt(body.data.expires_at);
  }catch(e){setError(e instanceof Error?e.message:t("เกิดข้อผิดพลาด","Request failed"));}finally{setBusy(false);}
 }
 function rescan(){
  if(status?.platform==="windows")(window as DisplayWindow).chrome?.webview?.postMessage("customer-display-rescan");
  setStatus(readDisplayStatus());
 }
 const native=status?.platform==="windows"||status?.platform==="android";
 const statusText=!status?t("กำลังตรวจสอบ","Checking"):status.allowed===false?t("ปิดโดยนโยบายอุปกรณ์","Disabled by device policy"):status.active===true?t("หน้าต่างจอที่สองเปิดแล้ว","Second display window open"):status.available===false?t("ไม่พบจอแยก","No separate display detected"):status.available===true?t("พบจอแยก · ยังไม่ยืนยันการเปิด","Separate display detected · not verified open"):t("ยังไม่ทราบสถานะจอจริง","Physical display state unknown");
 const btn="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-800 disabled:opacity-50";
 return <main className="h-full min-h-0 w-full overflow-y-auto bg-slate-50 p-4 text-slate-900 sm:p-6">
  <div className="mx-auto max-w-5xl space-y-4">
   <a className={btn+" inline-block"} href="/preview/pos/settings">‹ {t("กลับหน้าตั้งค่า","Settings")}</a>
   <header><h1 className="text-2xl font-bold">{t("ตั้งค่าจอลูกค้า","Customer display")} · V2</h1><p className="mt-1 text-sm text-slate-600">{t("เชื่อมจอแสดงผลกับเครื่องแคชเชียร์ปัจจุบัน","Connect a display to this cashier terminal.")}</p></header>
   <section className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-3">
    <div><p className="text-xs text-slate-500">{t("สาขา","Branch")}</p><strong>{terminal.branchName??"—"}</strong></div>
    <div><p className="text-xs text-slate-500">{t("เครื่องแคชเชียร์","Terminal")}</p><strong>{terminal.code??(bound?t("ลงทะเบียนแล้ว","Registered"):"—")}</strong></div>
    <div><p className="text-xs text-slate-500">{t("ระบบ","Platform")}</p><strong>{status?.platform==="windows"?"Windows Web POS":status?.platform==="android"?"Android POS":status?"Web Browser":"—"}</strong></div>
   </section>
   <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-bold">{t("จอที่ 2 บนเครื่อง POS","Integrated second screen")}</h2><button type="button" className={btn} onClick={rescan}>{t("ตรวจสอบจออีกครั้ง","Rescan displays")}</button></div>
    <div className="flex flex-wrap gap-3"><div className="min-w-[140px] rounded-lg border bg-slate-50 p-4"><p className="text-xs">{t("จอที่ 1","Screen 1")}</p><strong>{t("หน้าขาย POS","Cashier")}</strong></div><div className="min-w-[180px] flex-1 rounded-lg border bg-slate-50 p-4"><p className="text-xs">{t("จอที่ 2","Screen 2")}</p><strong>{statusText}</strong>{status?.count!=null&&<p className="text-xs">{t("จำนวนจอที่ระบบพบ","Detected displays")}: {status.count}</p>}</div></div>
    <p className="text-sm text-slate-600">{status?.platform==="windows"?t("ตั้งค่า Windows Display เป็น Extend (Win + P) โปรแกรม Web POS ที่รองรับจะเปิดจอลูกค้าแยกอัตโนมัติ","Use Windows Extend (Win + P). Supported Web POS opens the secondary display automatically."):status?.platform==="android"?t("ใช้ Android POS Modern ที่รองรับจอแยก และตรวจนโยบาย MDM หากจอไม่เปิด","Use a dual-screen-capable Android POS Modern runtime and check MDM policy."):t("เบราว์เซอร์ทั่วไปไม่ยืนยันตำแหน่งจอจริง ให้เปิดหน้าจอแยกแล้วลากไปจอที่ 2 หรือใช้การจับคู่ด้านล่าง","A browser cannot verify physical monitor placement. Move a separate window to screen 2 or pair another device.")}</p>
    {!native&&<a className={btn+" inline-block"} href="/customer-display/v2" target="_blank" rel="noreferrer">{t("เปิดจอแยกสำหรับจับคู่","Open separate display for pairing")}</a>}
    <a className={btn+" inline-block"} href="/preview/pos/customer-display/v2-preview">{t("ดูตัวอย่างรูปแบบจอ","Preview layout")}</a>
   </section>
   <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
    <h2 className="font-bold">{t("โลโก้จอที่ 2","Customer display logo")}</h2>
    <label className="grid gap-1 text-sm font-semibold">{t("เลือกโลโก้ที่แสดงขณะรอขาย","Choose the idle logo")}
     <select className={btn+" w-full sm:max-w-md"} value={branding} disabled={!brandingKey} onChange={e=>{setBranding(parseCustomerDisplayBranding(e.target.value));setBrandingNotice("");}}>
      <option value="system">{t("โลโก้ระบบ CpiPOS","CpiPOS system logo")}</option>
      <option value="store">{t("โลโก้ร้านค้า (ถ้าไม่มี ใช้โลโก้ระบบ)","Store logo (system fallback)")}</option>
     </select>
    </label>
    <button type="button" disabled={!brandingKey} onClick={saveBranding} className="rounded-xl bg-blue-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">{t("บันทึกโลโก้จอที่ 2","Save screen 2 logo")}</button>
    <p className="text-xs text-slate-600">{t("เฉพาะเครื่องและสาขานี้ ไม่เปลี่ยนโลโก้ร้านบนใบเสร็จหรือหน้าขาย","Applies to this terminal and branch only. Receipt and cashier logos remain unchanged.")}</p>
    {brandingNotice&&<p role="status" className="text-sm text-slate-700">{brandingNotice}</p>}
   </section>
   <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
    <h2 className="font-bold">{t("รูปแบบและการหมุนจอลูกค้า","Customer display orientation")}</h2>
    <label className="grid gap-1 text-sm font-semibold">{t("แนวจอที่ 2","Screen 2 orientation")}
      <select className={btn+" w-full sm:max-w-md"} value={orientation} onChange={e=>{setOrientation(parseCustomerDisplayOrientation(e.target.value));setOrientationNotice("");}}>
        <option value="auto">{t("อัตโนมัติตามแนวจอจริง","Automatic")}</option>
        <option value="landscape">{t("แนวนอน","Landscape")}</option>
        <option value="portrait">{t("แนวตั้ง · หมุนขวาเมื่อจอจริงเป็นแนวนอน","Portrait · rotate right on landscape display")}</option>
        <option value="portrait-left">{t("แนวตั้ง · หมุนซ้ายเมื่อจอจริงเป็นแนวนอน","Portrait · rotate left on landscape display")}</option>
      </select>
    </label>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={!preferenceKey} onClick={saveOrientation} className="rounded-xl bg-blue-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">{t("บันทึกแนวจอที่ 2","Save screen 2 orientation")}</button>
      <button type="button" className={btn} onClick={()=>setDualPreview(v=>!v)} aria-expanded={dualPreview}>{dualPreview?t("ซ่อนวิว 2 จอ","Hide dual preview"):t("ดูวิว 2 จอ","View both screens")}</button>
    </div>
    <p className="text-xs text-slate-600">{t("การตั้งค่านี้หมุนเฉพาะเนื้อหาจอลูกค้า Native บนเครื่องปัจจุบัน ไม่หมุนหน้าขายหรือ Windows Desktop และไม่เปลี่ยนการตั้งค่าจอบนอุปกรณ์อื่น","This changes only native customer-display content on the current terminal, not the cashier, OS desktop, or other devices.")}</p>
    {orientation!==orientationSaved&&<p className="text-xs text-amber-700">{t("กำลังดูตัวอย่าง · ยังไม่ได้บันทึก","Preview only · not saved")}</p>}
    {orientationNotice&&<p role="status" className="text-sm text-slate-700">{orientationNotice}</p>}
    {dualPreview&&<div className="space-y-3 rounded-xl bg-slate-100 p-3">
      <div className="flex flex-wrap items-center gap-2"><strong className="text-sm">{t("ตัวอย่างจำลองทั้งสองจอ","Two-screen simulation")}</strong><select aria-label={t("สถานะตัวอย่าง","Demo state")} className={btn} value={previewPhase} onChange={e=>setPreviewPhase(e.target.value)}>{[["idle",t("รอขาย","Idle")],["cart",t("เพิ่มสินค้า","Cart")],["cash",t("รับเงินสด","Cash")],["qr",t("QR จำลอง","Demo QR")],["paid",t("ชำระสำเร็จ","Paid")]].map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
       <div className="min-w-0 space-y-2"><h3 className="text-sm font-bold">{t("จอที่ 1 · แคชเชียร์ (จำลอง)","Screen 1 · Cashier (demo)")}</h3>
        <div className="aspect-video overflow-hidden rounded-xl border-4 border-slate-800 bg-white p-2 text-xs">
         <div className="flex h-full flex-col gap-2"><div className="rounded bg-blue-700 p-2 font-bold text-white">CpiPOS · {t("หน้าขาย","Cashier")}</div>
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-2"><div className="grid grid-cols-2 content-start gap-1">{(th?["ลาเต้เย็น","ขนมปังปิ้งเนยนม","น้ำดื่ม","สินค้า"]:["Iced Latte","Butter Milk Toast","Water","Product"]).map(label=><div key={label} className="rounded border bg-slate-50 p-2">{label}</div>)}</div>
           <div className="flex flex-col rounded border p-2"><strong>{t("รายการขาย","Cart")}</strong>{previewPhase!=="idle"&&<div className="mt-2 space-y-1"><div>2 × 75.00</div><div>1 × 65.00</div><div>2 × 20.00</div></div>}<div className="mt-auto font-bold">THB {previewPhase==="idle"?"0.00":"255.00"}</div><div className="mt-1 rounded bg-green-700 p-1 text-center text-white">{previewPhase==="paid"?t("สำเร็จ","Paid"):previewPhase==="qr"?"QR":previewPhase==="cash"?t("เงินสด","Cash"):t("ชำระเงิน","Pay")}</div></div>
          </div>
         </div>
        </div>
       </div>
       <div className="min-w-0 space-y-2"><h3 className="text-sm font-bold">{t("จอที่ 2 · ลูกค้า (ตัวแสดงผล V2)","Screen 2 · Customer (V2 renderer)")}</h3>
        <div className={"mx-auto overflow-hidden rounded-xl border-4 border-slate-800 bg-white "+(orientation.startsWith("portrait")?"aspect-[9/16] w-full max-w-[280px]":"aspect-video w-full")}>
         <iframe title={t("จำลองจอลูกค้า","Customer display simulation")} src={"/visual-review/customer-display-v2?"+new URLSearchParams({orientation,phase:previewPhase,lang}).toString()} className="h-full w-full border-0" loading="lazy"/>
        </div>
       </div>
      </div>
      <p className="text-xs text-slate-600">{t("ตัวอย่างนี้ไม่ใช้ข้อมูลขายจริง ไม่ส่งคำสั่งชำระเงิน และไม่เปิดหน้าขายซ้ำ","This simulation uses no live sales, sends no payment commands and does not open another cashier.")}</p>
    </div>}
   </section>
   <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
    <h2 className="font-bold">{t("จอลูกค้าบนอุปกรณ์แยก","Separate customer device")}</h2>
    <p className="text-sm text-slate-600">{t("ใช้รหัสจับคู่เฉพาะเมื่อจอลูกค้าอยู่คนละเครื่อง เช่น แท็บเล็ตหรือเบราว์เซอร์แยก","Pair only a separate tablet or browser. Integrated displays do not need a code.")}</p>
    <button type="button" disabled={!bound||busy} onClick={()=>void createPairing()} className="rounded-xl bg-blue-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">{busy?"…":t("สร้างรหัสจับคู่ 6 หลัก","Create 6-digit pairing code")}</button>
    {!bound&&<p className="text-sm text-slate-600">{t("กรุณาเข้าสู่ระบบด้วยเครื่อง POS ที่ลงทะเบียนก่อน","Sign in with a registered POS terminal first.")}</p>}
    {valid&&<div className="rounded-lg border bg-slate-50 p-4"><p className="text-3xl font-bold tracking-widest tabular-nums">{pairingCode}</p><p className="text-xs">{t("หมดอายุ","Expires")}: {new Date(expiresAt!).toLocaleTimeString(th?"th-TH":"en-US")}</p><a className={btn+" mt-3 inline-block"} href="/customer-display/v2" target="_blank" rel="noreferrer">{t("เปิดหน้าจอสำหรับกรอกรหัส","Open pairing screen")}</a></div>}
    {pairingCode&&!valid&&<p className="text-sm">{t("รหัสหมดอายุ กรุณาสร้างใหม่","Code expired. Create a new one.")}</p>}
    {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
   </section>
  </div>
 </main>;
}
