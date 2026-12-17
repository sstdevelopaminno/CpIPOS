"use client";

import { useCallback, useState, useRef, type FormEvent } from "react";
import MobileCounterScanner from "./scanner";
import MobilePaymentPanel from "./payment-panel";
import {readMobileJournal,recoverMobileClose,MOBILE_JOURNAL_KEY,type MobileCashDraft} from "@/lib/retail-wholesale/mobile-payment-journal";


type Unit = "piece" | "pack" | "carton";
const unitLabels: Record<Unit,string> = {piece:"ชิ้น",pack:"แพ็ก",carton:"ลัง"};
type Quote = {lines:Array<{productId:string;name:string;baseQuantity:number;lineTotalSatang:number}>;fiscal:{subtotalMinor:number;vatMinor:number;grandTotalMinor:number;discountMinor:number;vat:{mode:string};checkoutEligible:boolean};policyId:string;policyRevision:string;readOnly:true;checkoutEnabled:false;stockReserved:false};
type Product = { id: string; name: string; sku: string | null; category: string | null; reference_price: number; thumbnail_url: string | null; revision: string|null; units: Unit[]; wholesale_ready: boolean };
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
  const [message, setMessage] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [query, setQuery] = useState("");
  const [scanning, setScanning] = useState(false);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [units, setUnits] = useState<Record<string,Unit>>({});
  const [priceMode,setPriceMode] = useState<"retail"|"wholesale">("retail");
  const [quoteEnabled,setQuoteEnabled] = useState(false);
  const [quote,setQuote] = useState<Quote|null>(null);
  const [transactionShift,setTransactionShift]=useState<string|null>(null);
  const [paymentBlocked,setPaymentBlocked]=useState(false);
  const [recoveryShift,setRecoveryShift]=useState<string|null>(null);
  const recovering=useRef(false);
  const locked=busy||paymentBlocked;
  const clearPaidCart=useCallback(()=>{setCart({});setUnits({});setQuote(null);setScanning(false);},[]);
  async function request(path: string, body?: object) {
    const response = await fetch(path, { method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store",
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    const result = await response.json();
    if (!response.ok) throw new Error(errors[result.error?.code] ?? "ไม่สามารถดำเนินการได้ โปรดตรวจสอบสิทธิ์และลองใหม่");
    return result.data;
  }
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setMessage("");
    try { await action(); } catch (e) { setMessage(e instanceof Error ? e.message : "เกิดข้อผิดพลาด"); }
    finally { setBusy(false); }
  }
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
    if (data.shift_open !== true) { setScanning(false); setProducts([]); setCart({}); setQuery(""); setQuote(null); setUnits({}); setQuoteEnabled(false); }
    setDeviceCode(data.device_code ?? "");
    setStep(data.shift_open === true ? "ready" : "shift");
  }
  function recoverClosedShift(){
    if(recovering.current||!recoveryShift||busy)return;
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
  function catalog() {
    if(locked)return;
    setScanning(false); setProducts([]); setCart({}); setUnits({}); setQuote(null); setQuoteEnabled(false);
    void perform(async () => {
      const data = await request("/api/mobile-counter/products");
      if (data.checkout_enabled !== false || !Array.isArray(data.products)) throw new Error("ข้อมูลสินค้าไม่พร้อม");
      setProducts(data.products); setQuoteEnabled(data.quote_enabled === true);
    });
  }
  function add(id: string, delta: number) {
    if(locked)return;
    setQuote(null);
    setCart(old => ({ ...old, [id]: Math.max(0, (old[id] ?? 0) + delta) }));
  }
  const scanSku = useCallback((raw: string) => {
    setScanning(false); if(locked)return;setQuote(null);
    const matches = products.filter(p => p.sku === raw.trim());
    if (matches.length !== 1) { setMessage("ไม่พบ SKU ที่ตรงกันเพียงรายการเดียว"); return; }
    const id = matches[0].id;
    setCart(old => ({ ...old, [id]: (old[id] ?? 0) + 1 }));
    setQuery("");
    setMessage("เพิ่ม " + matches[0].name + " แล้ว");
  }, [products,locked]);
  function previewQuote() {
    setQuote(null);
    void perform(async()=>{
      if(step!=="ready"||locked||!quoteEnabled||scanning)throw new Error("ยังไม่พร้อมคำนวณราคา");
      const selected=products.filter(p=>(cart[p.id]??0)>0);
      if(!selected.length||selected.some(p=>!p.revision||!p.units.includes(units[p.id]??"piece")))throw new Error("มีสินค้าที่ยังไม่ได้กำหนดเงื่อนไขราคา RW");
      if(priceMode==="wholesale"&&selected.some(p=>p.wholesale_ready!==true))throw new Error("มีสินค้าที่ยังไม่รองรับราคาส่งบน Mobile Counter กรุณาเลือกราคาปลีกหรือนำสินค้าออก");
      const data=await request("/api/mobile-counter/quote",{priceMode,lines:selected.map(p=>({productId:p.id,unit:units[p.id]??"piece",quantity:cart[p.id],revision:p.revision}))});
      if(data.readOnly!==true||data.checkoutEnabled!==false||data.stockReserved!==false||!Number.isSafeInteger(data.fiscal?.grandTotalMinor))throw new Error("ไม่สามารถยืนยันราคาทดลอง");
      setQuote(data);
    });
  }
  const draft:MobileCashDraft|null=transactionShift&&quote&&quote.fiscal.checkoutEligible===true&&quote.fiscal.vat?.mode==="disabled"&&quote.fiscal.discountMinor===0&&quote.fiscal.vatMinor===0
    ? {priceMode,expectedMinor:quote.fiscal.grandTotalMinor,policyId:quote.policyId,policyRevision:quote.policyRevision,
       lines:products.filter(p=>(cart[p.id]??0)>0).map(p=>({productId:p.id,unit:units[p.id]??"piece",quantity:cart[p.id],revision:p.revision??""}))}:null;
  const visible = products.filter(p => (p.name + " " + (p.sku ?? "") + " " + (p.category ?? "")).toLowerCase().includes(query.toLowerCase()));
  return <main style={{maxWidth:680,margin:"0 auto",padding:16,display:"grid",gap:16,color:"#102b49",background:"#f5f7fa",height:"100dvh",overflowY:"auto",overscrollBehaviorY:"contain"}}>
    <header><h1>CpiPOS Mobile Counter</h1><p>{transactionShift?"เคาน์เตอร์มือถือ · เงินสด":"ระบบทดลอง · ยังไม่เปิดรับชำระเงินจริง"}</p></header>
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
      <p>ต้องมี Session และกะของเครื่องมือถือที่ได้รับอนุญาตก่อนโหลดข้อมูล</p>
      <button style={button} disabled={locked||step!=="ready"} onClick={catalog}>โหลดสินค้าจากระบบ</button>
      <input style={field} disabled={locked||step!=="ready"} aria-label="ค้นหาสินค้า หรือ SKU" placeholder="ชื่อสินค้า / SKU" value={query} onChange={e=>setQuery(e.target.value)}
       onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();scanSku(query)}}}/>
      <button style={button} disabled={locked||products.length===0||scanning} onClick={()=>setScanning(true)}>สแกนบาร์โค้ดด้วยกล้อง</button>
      {scanning && <MobileCounterScanner onScan={scanSku} onClose={()=>setScanning(false)}/> }
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:8}}>
        {visible.slice(0,100).map(p=><button style={button} key={p.id} disabled={locked||step!=="ready"} onClick={()=>add(p.id,1)}>{p.thumbnail_url && <img src={p.thumbnail_url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" width={96} height={96} style={{display:"block",objectFit:"contain",margin:"0 auto 8px",borderRadius:8}} onError={e=>{e.currentTarget.style.display="none"}}/>}{p.name}<br/>ราคาอ้างอิง {p.reference_price.toFixed(2)} บาท</button>)}
      </div>
      <h2>{transactionShift?"ตะกร้าขาย":"ตะกร้าทดลอง"}</h2>
      <label>รูปแบบราคา <select style={field} disabled={locked||scanning||step!=="ready"} value={priceMode} onChange={e=>{setPriceMode(e.target.value==="wholesale"?"wholesale":"retail");setQuote(null)}}><option value="retail">ราคาปลีก</option><option value="wholesale">ราคาส่ง</option></select></label>
      {priceMode==="wholesale"&&products.some(p=>cart[p.id]>0&&p.wholesale_ready!==true)&&<p role="alert">มีสินค้าในตะกร้าที่ยังไม่รองรับราคาส่ง กรุณาเลือกราคาปลีกหรือนำสินค้าออก</p>}
      {products.filter(p=>cart[p.id]>0).map(p=><div key={p.id} style={{display:"flex",gap:8,alignItems:"center"}}><span style={{flex:1}}>{p.name}<select aria-label={"หน่วยขาย "+p.name} style={button} disabled={locked||scanning||step!=="ready"||!p.units.length} value={units[p.id]??"piece"} onChange={e=>{setUnits(old=>({...old,[p.id]:e.target.value as Unit}));setQuote(null)}}>{p.units.length?p.units.map(u=><option key={u} value={u}>{unitLabels[u]}</option>):<option value="piece">ยังไม่พร้อมคำนวณ</option>}</select></span><button style={button} disabled={locked||step!=="ready"} onClick={()=>add(p.id,-1)}>−</button>{cart[p.id]}<button style={button} disabled={locked||step!=="ready"} onClick={()=>add(p.id,1)}>+</button></div>)}
      <button style={button} disabled={locked||scanning||step!=="ready"||!Object.values(cart).some(q=>q>0)} onClick={()=>{setCart({});setUnits({});setQuote(null)}}>ล้างตะกร้า</button>
      <button style={button} disabled={locked||scanning||step!=="ready"||!quoteEnabled||!Object.values(cart).some(q=>q>0)||(priceMode==="wholesale"&&products.some(p=>cart[p.id]>0&&p.wholesale_ready!==true))} onClick={previewQuote}>คำนวณราคา RW จาก Server</button>
      {quote && <div aria-live="polite"><p>ยอดก่อนภาษี {(quote.fiscal.subtotalMinor/100).toFixed(2)} บาท</p><p>ภาษี {(quote.fiscal.vatMinor/100).toFixed(2)} บาท</p><strong>ยอดรวม {(quote.fiscal.grandTotalMinor/100).toFixed(2)} บาท</strong><p>ยังไม่ได้จองสต๊อกหรือรับชำระเงินจริง</p></div>}
      {transactionShift&&step==="ready" ? <MobilePaymentPanel key={transactionShift} shiftId={transactionShift} draft={scanning?null:draft}
         canClose={!scanning&&!Object.values(cart).some(q=>q>0)} parentBusy={busy} onBlock={setPaymentBlocked} onSettled={clearPaidCart}
         onClosed={()=>{clearPaidCart();setPaymentBlocked(true);void perform(async()=>{await resumeSession();setMessage("ยืนยันปิดกะแล้ว");});}}/>
        : <button style={button} disabled>ชำระเงิน (ยังไม่เปิดใช้งาน)</button>}
      <small>ราคาหน้ารายการเป็นราคาอ้างอิงเท่านั้น ให้คำนวณจาก Server ก่อนตรวจสอบยอดทดลอง ยังไม่ตัดสต๊อก</small>
    </section>
  </main>;
}
