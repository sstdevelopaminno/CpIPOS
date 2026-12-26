"use client";

import { useCallback, useState, useRef, type FormEvent } from "react";
import MobileCounterScanner from "./scanner";
import MobileCounterInstall from "./install";
import MobilePaymentPanel from "./payment-panel";
import {readMobileJournal,recoverMobileClose,MOBILE_JOURNAL_KEY} from "@/lib/retail-wholesale/mobile-payment-journal";


import {bindMobilePaymentQuote,mobileCashDraftFromQuote,type BoundMobileQuote} from "@/lib/retail-wholesale/mobile-payment-quote";
import {MOBILE_CATALOG_PAGE_SIZE} from "@/lib/retail-wholesale/mobile-catalog-query";

type Unit = "piece" | "pack" | "carton";
type Product = { id: string; name: string; sku: string | null; category: string | null; reference_price: number; thumbnail_url: string | null; revision: string|null; units: Unit[]; wholesale_ready: boolean; sell_unit:string; retail_unit_price_minor:number|null; wholesale_unit_price_minor:number|null; wholesale_applied:boolean; pack_base_units:number|null; carton_base_units:number|null };
function unitLabel(p:Product,u:Unit){
  return u==="piece"?p.sell_unit:u==="pack"?`แพ็ก (${p.pack_base_units} ${p.sell_unit})`:`ลัง (${p.carton_base_units} ${p.sell_unit})`;
}
function priceLabel(p:Product,mode:"retail"|"wholesale"){
  const amount=mode==="wholesale"?p.wholesale_unit_price_minor:p.retail_unit_price_minor;
  if(amount===null)return "ราคาไม่พร้อม";
  const label=mode==="retail"?"ปลีก":p.wholesale_applied?"ส่ง":"ปลีก (ยังไม่เข้าเงื่อนไขราคาส่ง)";
  return `${label} ${(amount/100).toFixed(2)} บาท/${p.sell_unit}`;
}
type Step = "store" | "branch" | "employee" | "device" | "shift" | "ready";
const titles: Record<Step, string> = { store: "รหัสร้าน", branch: "ยืนยันสาขาที่ได้รับอนุญาต", employee: "รหัสพนักงาน", device: "ยืนยันเข้าเครื่องขายมือถือ", shift: "เปิดกะขาย", ready: "พร้อมทดสอบรายการสินค้า" };
const errors: Record<string, string> = {
  pilot_not_configured: "ยังไม่ได้เปิดสิทธิ์สำหรับเคาน์เตอร์มือถือ",
  pilot_denied: "ไม่ได้รับอนุญาตให้เข้าสู่ระบบ",
  pilot_scope_denied: "ร้านหรือสาขานี้ไม่ได้รับอนุญาต",
  device_claim_not_released: "ยังไม่เปิดการเข้าเครื่องขายมือถือ",
  rate_limited: "ลองหลายครั้งเกินไป กรุณาลองใหม่ภายหลัง",
  mobile_close_cash_mismatch: "เงินสดปิดกะไม่ตรงกับเงินสดเปิดกะ กรุณาตรวจนับอีกครั้ง",
  mobile_close_financial_reconciliation_required: "พบรายการขาย ต้องกระทบยอดก่อนปิดกะ",
  mobile_close_not_released: "ยังไม่เปิดสิทธิ์ทดสอบปิดกะ",
  mobile_catalog_barcode_ambiguous: "บาร์โค้ดซ้ำมากกว่าหนึ่งสินค้า กรุณาให้ผู้ดูแลตรวจสอบ",
  mobile_catalog_invalid: "รหัสหรือคำค้นหาไม่ถูกต้อง",
  mobile_close_binding_recovery_required: "สถานะกะเปลี่ยนแล้ว กรุณาตรวจสอบ Session ก่อนลองใหม่"
};
const button = { padding: 14, borderRadius: 10, border: "1px solid #b5c4d4", fontSize: 16, cursor: "pointer" };
const field = { ...button, width: "100%" };
export default function MobileCounterPage() {
  const [enabled, setEnabled] = useState(false);
  const [sessionEnabled, setSessionEnabled] = useState(false);
  const [shiftEnabled, setShiftEnabled] = useState(false);
  const [openingCash, setOpeningCash] = useState("");
  const [closingCash, setClosingCash] = useState("");
  const [emptyCloseEnabled, setEmptyCloseEnabled] = useState(false);
  const [deviceCode, setDeviceCode] = useState("");
  const [step, setStep] = useState<Step>("store");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const actionBusy=useRef(false);
  const [message, setMessage] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [query, setQuery] = useState("");
  const [pageIds,setPageIds]=useState<string[]>([]);
  const [catalogFilter,setCatalogFilter]=useState("");
  const [catalogOffset,setCatalogOffset]=useState(0);
  const [nextOffset,setNextOffset]=useState<number|null>(null);
  const [scanning, setScanning] = useState(false);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [units, setUnits] = useState<Record<string,Unit>>({});
  const [priceMode,setPriceMode] = useState<"retail"|"wholesale">("retail");
  const [quoteEnabled,setQuoteEnabled] = useState(false);
  const [quote,setQuote] = useState<BoundMobileQuote|null>(null);
  const [transactionShift,setTransactionShift]=useState<string|null>(null);
  const [paymentBlocked,setPaymentBlocked]=useState(false);
  const [recoveryShift,setRecoveryShift]=useState<string|null>(null);
  const recovering=useRef(false);
  const locked=busy||paymentBlocked;
  const clearPaidCart=useCallback(()=>{setCart({});setUnits({});setQuote(null);setScanning(false);},[]);
  const request=useCallback(async(path: string, body?: object)=> {
    const response = await fetch(path, { method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", signal:AbortSignal.timeout(25000),
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    const result = await response.json();
    if (!response.ok) throw new Error(errors[result.error?.code] ?? "ไม่สามารถดำเนินการได้ โปรดตรวจสอบสิทธิ์และลองใหม่");
    return result.data;
  },[]);
  const perform=useCallback(async(action: () => Promise<void>)=> {
    if (actionBusy.current) return;
    actionBusy.current=true;setBusy(true); setMessage("");
    try { await action(); } catch (e) { setMessage(e instanceof Error ? e.message : "เกิดข้อผิดพลาด"); }
    finally { actionBusy.current=false;setBusy(false); }
  },[]);
  async function resumeSession() {
    const data = await request("/api/mobile-counter/session");
    setEnabled(true); setSessionEnabled(true);
    setShiftEnabled(data.shift_enabled === true);
    setEmptyCloseEnabled(data.empty_shift_close_enabled === true);
    const activeShift=data.checkout_enabled===true&&typeof data.transaction_shift_id==="string"?data.transaction_shift_id:null;
    setTransactionShift(activeShift);
    let journalExists=false;
    setRecoveryShift(null);
    try{
      const j=readMobileJournal(localStorage);
      journalExists=j!==null;
      if(!activeShift&&data.shift_open!==true&&data.close_recovery_enabled===true&&j?.kind==="close")setRecoveryShift(j.shiftId);
    }catch{journalExists=true;}
    setPaymentBlocked(Boolean(activeShift)||journalExists||data.checkout_enabled===true);
    if(journalExists&&!activeShift)setMessage("มีรายการเดิมที่ยังยืนยันผลไม่ได้ ตรวจสอบหลักฐานปิดกะก่อนเปิดกะใหม่ หรือติดต่อผู้ดูแล");
    if (data.shift_open !== true) { setScanning(false); setProducts([]); setPageIds([]);setCatalogFilter("");setCatalogOffset(0);setNextOffset(null);setCart({}); setQuery(""); setQuote(null); setUnits({}); setQuoteEnabled(false); }
    setDeviceCode(data.device_code ?? "");
    setStep(data.shift_open === true ? "ready" : "shift");
  }
  function recoverClosedShift(){
    if(recovering.current||!recoveryShift||actionBusy.current)return;
    recovering.current=true;
    void perform(async()=>{
      try{
        if(!navigator.locks)throw new Error("เบราว์เซอร์นี้ไม่รองรับการป้องกันรายการซ้ำ");
        await navigator.locks.request(MOBILE_JOURNAL_KEY,{mode:"exclusive",ifAvailable:true},async lock=>{
          if(!lock)throw new Error("อีกหน้าต่างกำลังดำเนินรายการ");
          const j=readMobileJournal(localStorage);
          if(j?.kind!=="close"||j.shiftId!==recoveryShift)throw new Error("รายการเดิมเปลี่ยน กรุณาตรวจสอบ Session อีกครั้ง");
          const receipt=await recoverMobileClose(localStorage,j,async()=>{
            const res=await fetch("/api/mobile-counter/transactions",{method:"POST",credentials:"same-origin",cache:"no-store",
              headers:{"Content-Type":"application/json","x-mobile-shift":j.shiftId},body:JSON.stringify({action:"close_status",input:{}}),signal:AbortSignal.timeout(20000)});
            const result=await res.json();
            if(!res.ok||!Object.hasOwn(result,"data"))throw new Error("ยังยืนยันผลปิดกะไม่ได้");
            return result.data;
          });
          if(!receipt)throw new Error("Server ยังยืนยันผลปิดกะไม่ได้ ห้ามปิดซ้ำ");
          clearPaidCart();await resumeSession();
          setMessage("กู้หลักฐานปิดกะสำเร็จ: "+(receipt.actualMinor/100).toFixed(2)+" บาท");
        });
      }finally{recovering.current=false;}
    });
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void perform(async () => {
      if (step === "ready") return;
      if (step === "shift") {
        if(paymentBlocked||readMobileJournal(localStorage))throw new Error("มีรายการเดิมค้างอยู่ ห้ามเปิดกะใหม่");
        if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(openingCash)) throw new Error("กรุณากรอกยอดเงินสดเปิดกะที่นับจริง");
        await request("/api/mobile-counter/shifts/open", { opening_cash: Number(openingCash) });
        await resumeSession(); return;
      }
      await request("/api/mobile-counter/login", { step, code });
      if (step === "device") { await resumeSession(); return; }
      setCode("");
      if (step === "store") setStep("branch");
      if (step === "branch") setStep("employee");
      if (step === "employee") setStep("device");
    });
  }
  function closeEmptyShift(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void perform(async () => {
      if (step !== "ready" || paymentBlocked || readMobileJournal(localStorage) || !emptyCloseEnabled || scanning || Object.values(cart).some(q => q > 0)) throw new Error("กรุณาปิดกล้องและล้างตะกร้าทดลองก่อนปิดกะ");
      if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(closingCash)) throw new Error("กรุณากรอกยอดเงินสดปิดกะที่นับจริง");
      const data = await request("/api/mobile-counter/shifts/close", { closing_cash: Number(closingCash) });
      if (data.shift_open !== false) throw new Error("ยังไม่สามารถยืนยันการปิดกะ");
      setClosingCash(""); setOpeningCash(""); setScanning(false); setProducts([]); setCart({}); setQuery("");
      await resumeSession();
      setMessage("ยืนยันปิดกะทดสอบแล้ว");
    });
  }
  function catalog(filter="",offset=0) {
    if(locked||step!=="ready")return;
    setScanning(false);
    void perform(async () => {
      const params=new URLSearchParams({q:filter,offset:String(offset)});
      const data=await request("/api/mobile-counter/products?"+params);
      if(data.checkout_enabled!==false||!Array.isArray(data.products)||data.products.length>MOBILE_CATALOG_PAGE_SIZE||
        (data.next_offset!==null&&data.next_offset!==offset+MOBILE_CATALOG_PAGE_SIZE))throw new Error("ข้อมูลสินค้าไม่พร้อม");
      const rows=data.products as Product[];
      setProducts(old=>[...old.filter(p=>(cart[p.id]??0)>0&&!rows.some(row=>row.id===p.id)),...rows]);
      setPageIds(rows.map(p=>p.id));setCatalogOffset(offset);setCatalogFilter(filter);setNextOffset(data.next_offset);
      setQuote(null);setQuoteEnabled(data.quote_enabled===true);
    });
  }
  function add(id: string, delta: number) {
    if(locked)return;
    setQuote(null);
    setCart(old => ({ ...old, [id]: Math.max(0, (old[id] ?? 0) + delta) }));
  }
  function addFromCatalog(p:Product) {
    if(locked||step!=="ready"||!p.revision||!p.units.includes("piece"))return;
    if((cart[p.id]??0)>0&&(units[p.id]??"piece")!=="piece"){
      setMessage("สินค้าอยู่ในตะกร้าเป็นหน่วยรวม กรุณาเลือกหน่วยขายเดิมก่อนเพิ่ม");
      return;
    }
    setUnits(old=>({...old,[p.id]:"piece"}));
    add(p.id,1);
    setMessage("เพิ่ม "+p.name+" 1 "+p.sell_unit+" แล้ว");
  }
  const scanSku = useCallback((raw: string) => {
    setScanning(false);if(locked||step!=="ready")return;
    void perform(async()=>{
      const barcode=raw.trim();
      if(!barcode)throw new Error("กรุณากรอกหรือสแกนบาร์โค้ด");
      const data=await request("/api/mobile-counter/products?"+new URLSearchParams({barcode}));
      if(data.checkout_enabled!==false||!Array.isArray(data.products)||data.products.length!==1||data.products[0].sku!==barcode)
        throw new Error("ไม่พบบาร์โค้ดที่ตรงกันเพียงรายการเดียว");
      const p=data.products[0] as Product;
      if(!p.revision||!p.units.includes("piece"))throw new Error("สินค้านี้ยังไม่พร้อมคำนวณราคา");
      if((cart[p.id]??0)>0&&(units[p.id]??"piece")!=="piece")throw new Error("สินค้าอยู่ในตะกร้าเป็นหน่วยรวม กรุณาเลือกหน่วยขายเดิมก่อนสแกนเพิ่ม");
      setProducts(old=>[...old.filter(row=>row.id!==p.id),p]);
      setUnits(old=>({...old,[p.id]:"piece"}));
      setCart(old=>({...old,[p.id]:(old[p.id]??0)+1}));
      setQuote(null);setQuoteEnabled(data.quote_enabled===true);setQuery("");
      setMessage("เพิ่ม "+p.name+" 1 "+p.sell_unit+" แล้ว");
    });
  }, [locked,step,perform,request,cart,units]);
  function previewQuote() {
    setQuote(null);
    void perform(async()=>{
      if(step!=="ready"||locked||!quoteEnabled||scanning)throw new Error("ยังไม่พร้อมคำนวณราคา");
      const selected=products.filter(p=>(cart[p.id]??0)>0);
      if(!selected.length||selected.some(p=>!p.revision||!p.units.includes(units[p.id]??"piece")))throw new Error("มีสินค้าที่ยังไม่ได้กำหนดเงื่อนไขราคา RW");
      if(priceMode==="wholesale"&&selected.some(p=>p.wholesale_ready!==true))throw new Error("มีสินค้าที่ยังไม่รองรับราคาส่งบน Mobile Counter กรุณาเลือกราคาปลีกหรือนำสินค้าออก");
      const input={priceMode,lines:selected.map(p=>({productId:p.id,unit:units[p.id]??"piece",quantity:cart[p.id],revision:p.revision}))};
      const data=await request("/api/mobile-counter/quote",input);
      setQuote(bindMobilePaymentQuote(data,input,transactionShift));
    });
  }
  const currentSelection={priceMode,lines:products.filter(p=>(cart[p.id]??0)>0).map(p=>({productId:p.id,unit:units[p.id]??"piece",quantity:cart[p.id],revision:p.revision??""}))};
  const draft=mobileCashDraftFromQuote(quote,currentSelection,transactionShift);
  const visible=pageIds.flatMap(id=>{const p=products.find(row=>row.id===id);return p?[p]:[];});
  return <main style={{maxWidth:680,margin:"0 auto",padding:16,display:"grid",gap:16,color:"#102b49",background:"#f5f7fa",height:"100dvh",overflowY:"auto",overscrollBehaviorY:"contain"}}>
    <header><h1>CpiPOS Mobile Counter</h1><p>{transactionShift?"เคาน์เตอร์มือถือ · เงินสด":"ระบบทดลอง · ยังไม่เปิดรับชำระเงินจริง"}</p></header>
    {step !== "ready" && <MobileCounterInstall />}
    <section aria-label="เข้าสู่ระบบ" style={{padding:16,background:"white",borderRadius:12,display:"grid",gap:12}}>
      {!enabled ? <button style={button} disabled={busy} onClick={()=>void perform(async()=>{const data=await request("/api/mobile-counter/login");setSessionEnabled(data.session_enabled===true);setEnabled(true)})}>ตรวจสอบสิทธิ์เปิดใช้งาน</button> :
      <form onSubmit={submit} style={{display:"grid",gap:12}}>
        <h2>{titles[step]}</h2>
        {(step==="store"||step==="employee") && <input style={field} aria-label={titles[step]} type={step==="employee"?"password":"text"} inputMode={step==="employee"?"numeric":"text"} autoComplete="off" required value={code} onChange={e=>setCode(e.target.value)}/>}
        {step==="device" && !sessionEnabled && <p>ยังไม่เปิดสิทธิ์สร้าง Session เครื่องมือถือ</p>}
        {step==="shift" && <><p>เครื่อง {deviceCode} · กรอกยอดเงินสดที่นับจริง</p><input style={field} aria-label="เงินสดเปิดกะ" inputMode="decimal" value={openingCash} required onChange={e=>setOpeningCash(e.target.value)}/></>}
        {step==="ready" ? <p>เครื่อง {deviceCode} · กะเปิดแล้ว {transactionShift?"":"· ยังไม่เปิดชำระเงินจริง"}</p> : <button style={button} disabled={busy||(step==="device"&&!sessionEnabled)||(step==="shift"&&(!shiftEnabled||paymentBlocked))} type="submit">{step==="shift"?"ยืนยันเปิดกะ":step==="device"?"เข้าเครื่องขาย":"ถัดไป"}</button>}
      </form>}
      {recoveryShift&&<button style={button} disabled={busy} onClick={recoverClosedShift}>กู้หลักฐานปิดกะจาก Server</button>}
      {step!=="ready" && <button style={button} disabled={busy} onClick={()=>void perform(resumeSession)}>ตรวจสอบ Session เดิม</button>}
      {step==="ready" && !transactionShift && <form onSubmit={closeEmptyShift} style={{display:"grid",gap:12}}>
        <h2>ปิดกะทดสอบ (ไม่มีรายการขายจริง)</h2>
        {!emptyCloseEnabled && <p>ยังไม่เปิดสิทธิ์ปิดกะทดสอบ</p>}
        <input style={field} aria-label="เงินสดปิดกะ" inputMode="decimal" required value={closingCash} disabled={!emptyCloseEnabled||locked} onChange={e=>setClosingCash(e.target.value)}/>
        <button style={button} type="submit" disabled={!emptyCloseEnabled||locked||scanning||Object.values(cart).some(q=>q>0)}>ยืนยันปิดกะทดสอบ</button>
        <small>ต้องไม่มีรายการขายจริง และยอดเงินสดต้องตรงกับยอดเปิดกะ</small>
      </form>}
      <p role="status">{message}</p>
    </section>
    <section aria-label="รายการสินค้า" style={{padding:16,background:"white",borderRadius:12,display:"grid",gap:12}}>
      <h2>รายการสินค้า</h2>
      <label>รูปแบบราคา <select style={field} disabled={locked||scanning||step!=="ready"} value={priceMode} onChange={e=>{setPriceMode(e.target.value==="wholesale"?"wholesale":"retail");setQuote(null)}}><option value="retail">ราคาปลีก</option><option value="wholesale">ราคาส่ง</option></select></label>
      <small>ราคาต่อหน่วยขายเดิม ก่อนภาษี ยอดจริงยืนยันจาก Server ตามจำนวนในตะกร้า</small>
      <p>ต้องมี Session และกะของเครื่องมือถือที่ได้รับอนุญาตก่อนโหลดข้อมูล</p>
      <button style={button} disabled={locked||step!=="ready"} onClick={()=>catalog()}>โหลดสินค้าจากระบบ</button>
      <input style={field} disabled={locked||step!=="ready"} aria-label="ค้นหาชื่อสินค้า หรือบาร์โค้ด" placeholder="ชื่อสินค้า / บาร์โค้ด" value={query} onChange={e=>setQuery(e.target.value)}
       onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();scanSku(query)}}}/>
      <div style={{display:"flex",gap:8}}><button style={button} disabled={locked||scanning||step!=="ready"||!query.trim()} onClick={()=>catalog(query.trim())}>ค้นหาชื่อสินค้า</button><button style={button} disabled={locked||scanning||step!=="ready"||!query.trim()} onClick={()=>scanSku(query)}>เพิ่มด้วยบาร์โค้ด</button></div>
      <button style={button} disabled={locked||step!=="ready"||scanning} onClick={()=>setScanning(true)}>สแกนบาร์โค้ดด้วยกล้อง</button>
      {scanning && <MobileCounterScanner onScan={scanSku} onClose={()=>setScanning(false)}/> }
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:8}}>
        {visible.map(p=><button style={button} key={p.id} disabled={locked||step!=="ready"||!p.revision} onClick={()=>addFromCatalog(p)}>{p.thumbnail_url && <img src={p.thumbnail_url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" width={96} height={96} style={{display:"block",objectFit:"contain",margin:"0 auto 8px",borderRadius:8}} onError={e=>{e.currentTarget.style.display="none"}}/>}{p.name}<br/>{priceLabel(p,priceMode)}</button>)}
      </div>
      <div style={{display:"flex",gap:8,alignItems:"center"}}><button style={button} disabled={locked||scanning||catalogOffset===0} onClick={()=>catalog(catalogFilter,catalogOffset-MOBILE_CATALOG_PAGE_SIZE)}>ก่อนหน้า</button><span>หน้า {catalogOffset/MOBILE_CATALOG_PAGE_SIZE+1}</span><button style={button} disabled={locked||scanning||nextOffset===null} onClick={()=>catalog(catalogFilter,nextOffset??0)}>ถัดไป</button></div>
      <h2>{transactionShift?"ตะกร้าขาย":"ตะกร้าทดลอง"}</h2>
      {priceMode==="wholesale"&&products.some(p=>cart[p.id]>0&&p.wholesale_ready!==true)&&<p role="alert">มีสินค้าในตะกร้าที่ยังไม่รองรับราคาส่ง กรุณาเลือกราคาปลีกหรือนำสินค้าออก</p>}
      {products.filter(p=>cart[p.id]>0).map(p=><div key={p.id} style={{display:"flex",gap:8,alignItems:"center"}}><span style={{flex:1}}>{p.name}<select aria-label={"หน่วยขาย "+p.name} style={button} disabled={locked||scanning||step!=="ready"||!p.units.length} value={units[p.id]??"piece"} onChange={e=>{setUnits(old=>({...old,[p.id]:e.target.value as Unit}));setQuote(null)}}>{p.units.length?p.units.map(u=><option key={u} value={u}>{unitLabel(p,u)}</option>):<option value="piece">ยังไม่พร้อมคำนวณ</option>}</select></span><button style={button} disabled={locked||step!=="ready"} onClick={()=>add(p.id,-1)}>−</button>{cart[p.id]}<button style={button} disabled={locked||step!=="ready"} onClick={()=>add(p.id,1)}>+</button></div>)}
      <button style={button} disabled={locked||scanning||step!=="ready"||!Object.values(cart).some(q=>q>0)} onClick={()=>{setCart({});setUnits({});setQuote(null)}}>ล้างตะกร้า</button>
      <button style={button} disabled={locked||scanning||step!=="ready"||!quoteEnabled||!Object.values(cart).some(q=>q>0)||(priceMode==="wholesale"&&products.some(p=>cart[p.id]>0&&p.wholesale_ready!==true))} onClick={previewQuote}>คำนวณราคา RW จาก Server</button>
      {quote && <div aria-live="polite"><p>ยอดก่อนภาษี {(quote.fiscal.subtotalMinor/100).toFixed(2)} บาท</p><p>ภาษี {(quote.fiscal.vatMinor/100).toFixed(2)} บาท</p><strong>ยอดรวม {(quote.fiscal.grandTotalMinor/100).toFixed(2)} บาท</strong><p>ราคานี้ยังไม่ได้จองสต๊อกหรือรับชำระเงิน</p></div>}
      {transactionShift&&step==="ready" ? <MobilePaymentPanel key={transactionShift} shiftId={transactionShift} draft={scanning?null:draft}
         canClose={!scanning&&!Object.values(cart).some(q=>q>0)} parentBusy={busy} onBlock={setPaymentBlocked} onSettled={clearPaidCart}
         onClosed={()=>{clearPaidCart();setPaymentBlocked(true);void perform(async()=>{await resumeSession();setMessage("ยืนยันปิดกะแล้ว");});}}/>
        : <button style={button} disabled>ชำระเงิน (ยังไม่เปิดใช้งาน)</button>}
      <small>ราคาหน้ารายการเป็นราคาอ้างอิงเท่านั้น ให้คำนวณจาก Server ก่อนตรวจสอบยอดทดลอง ยังไม่ตัดสต๊อก</small>
    </section>
  </main>;
}
