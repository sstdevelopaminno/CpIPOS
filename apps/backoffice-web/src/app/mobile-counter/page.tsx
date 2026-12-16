"use client";

import { useCallback, useState, type FormEvent } from "react";
import MobileCounterScanner from "./scanner";

type Product = { id: string; name: string; sku: string | null; category: string | null; reference_price: number };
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
    if (data.shift_open !== true) { setScanning(false); setProducts([]); setCart({}); setQuery(""); }
    setDeviceCode(data.device_code ?? "");
    setStep(data.shift_open === true ? "ready" : "shift");
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void perform(async () => {
      if (step === "ready") return;
      if (step === "shift") {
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
      if (step !== "ready" || !emptyCloseEnabled || scanning || Object.values(cart).some(q => q > 0)) throw new Error("กรุณาปิดกล้องและล้างตะกร้าทดลองก่อนปิดกะ");
      if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(closingCash)) throw new Error("กรุณากรอกยอดเงินสดปิดกะที่นับจริง");
      const data = await request("/api/mobile-counter/shifts/close", { closing_cash: Number(closingCash) });
      if (data.shift_open !== false) throw new Error("ยังไม่สามารถยืนยันการปิดกะ");
      setClosingCash(""); setOpeningCash(""); setScanning(false); setProducts([]); setCart({}); setQuery("");
      await resumeSession();
      setMessage("ยืนยันปิดกะทดสอบแล้ว");
    });
  }
  function catalog() {
    setScanning(false); setProducts([]); setCart({});
    void perform(async () => {
      const data = await request("/api/mobile-counter/products");
      if (data.checkout_enabled !== false || !Array.isArray(data.products)) throw new Error("ข้อมูลสินค้าไม่พร้อม");
      setProducts(data.products);
    });
  }
  function add(id: string, delta: number) {
    setCart(old => ({ ...old, [id]: Math.max(0, (old[id] ?? 0) + delta) }));
  }
  const scanSku = useCallback((raw: string) => {
    setScanning(false);
    const matches = products.filter(p => p.sku === raw.trim());
    if (matches.length !== 1) { setMessage("ไม่พบ SKU ที่ตรงกันเพียงรายการเดียว"); return; }
    const id = matches[0].id;
    setCart(old => ({ ...old, [id]: (old[id] ?? 0) + 1 }));
    setQuery("");
    setMessage("เพิ่ม " + matches[0].name + " แล้ว");
  }, [products]);
  const visible = products.filter(p => (p.name + " " + (p.sku ?? "") + " " + (p.category ?? "")).toLowerCase().includes(query.toLowerCase()));
  return <main style={{maxWidth:680,margin:"0 auto",padding:16,display:"grid",gap:16,color:"#102b49",background:"#f5f7fa",height:"100dvh",overflowY:"auto",overscrollBehaviorY:"contain"}}>
    <header><h1>CpiPOS Mobile Counter</h1><p>ระบบทดลอง · ยังไม่เปิดรับชำระเงินจริง</p></header>
    <section aria-label="เข้าสู่ระบบ" style={{padding:16,background:"white",borderRadius:12,display:"grid",gap:12}}>
      {!enabled ? <button style={button} disabled={busy} onClick={()=>void perform(async()=>{const data=await request("/api/mobile-counter/login");setSessionEnabled(data.session_enabled===true);setEnabled(true)})}>ตรวจสอบสิทธิ์เปิดใช้งาน</button> :
      <form onSubmit={submit} style={{display:"grid",gap:12}}>
        <h2>{titles[step]}</h2>
        {(step==="store"||step==="employee") && <input style={field} aria-label={titles[step]} type={step==="employee"?"password":"text"} inputMode={step==="employee"?"numeric":"text"} autoComplete="off" required value={code} onChange={e=>setCode(e.target.value)}/>}
        {step==="device" && !sessionEnabled && <p>ยังไม่เปิดสิทธิ์สร้าง Session เครื่องมือถือ</p>}
        {step==="shift" && <><p>เครื่อง {deviceCode} · กรอกยอดเงินสดที่นับจริง</p><input style={field} aria-label="เงินสดเปิดกะ" inputMode="decimal" value={openingCash} required onChange={e=>setOpeningCash(e.target.value)}/></>}
        {step==="ready" ? <p>เครื่อง {deviceCode} · กะเปิดแล้ว · ยังไม่เปิดชำระเงินจริง</p> : <button style={button} disabled={busy||(step==="device"&&!sessionEnabled)||(step==="shift"&&!shiftEnabled)} type="submit">{step==="shift"?"ยืนยันเปิดกะ":step==="device"?"เข้าเครื่องขาย":"ถัดไป"}</button>}
      </form>}
      {step!=="ready" && <button style={button} disabled={busy} onClick={()=>void perform(resumeSession)}>ตรวจสอบ Session เดิม</button>}
      {step==="ready" && <form onSubmit={closeEmptyShift} style={{display:"grid",gap:12}}>
        <h2>ปิดกะทดสอบ (ไม่มีรายการขายจริง)</h2>
        {!emptyCloseEnabled && <p>ยังไม่เปิดสิทธิ์ปิดกะทดสอบ</p>}
        <input style={field} aria-label="เงินสดปิดกะ" inputMode="decimal" required value={closingCash} disabled={!emptyCloseEnabled||busy} onChange={e=>setClosingCash(e.target.value)}/>
        <button style={button} type="submit" disabled={!emptyCloseEnabled||busy||scanning||Object.values(cart).some(q=>q>0)}>ยืนยันปิดกะทดสอบ</button>
        <small>ต้องไม่มีรายการขายจริง และยอดเงินสดต้องตรงกับยอดเปิดกะ</small>
      </form>}
      <p role="status">{message}</p>
    </section>
    <section aria-label="รายการสินค้า" style={{padding:16,background:"white",borderRadius:12,display:"grid",gap:12}}>
      <h2>รายการสินค้า</h2>
      <p>ต้องมี Session และกะของเครื่องมือถือที่ได้รับอนุญาตก่อนโหลดข้อมูล</p>
      <button style={button} disabled={busy||step!=="ready"} onClick={catalog}>โหลดสินค้าจากระบบ</button>
      <input style={field} disabled={busy||step!=="ready"} aria-label="ค้นหาสินค้า หรือ SKU" placeholder="ชื่อสินค้า / SKU" value={query} onChange={e=>setQuery(e.target.value)}
       onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();scanSku(query)}}}/>
      <button style={button} disabled={busy||products.length===0||scanning} onClick={()=>setScanning(true)}>สแกนบาร์โค้ดด้วยกล้อง</button>
      {scanning && <MobileCounterScanner onScan={scanSku} onClose={()=>setScanning(false)}/> }
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:8}}>
        {visible.slice(0,100).map(p=><button style={button} key={p.id} disabled={busy||step!=="ready"} onClick={()=>add(p.id,1)}>{p.name}<br/>ราคาอ้างอิง {p.reference_price.toFixed(2)} บาท</button>)}
      </div>
      <h2>ตะกร้าทดลอง</h2>
      {products.filter(p=>cart[p.id]>0).map(p=><div key={p.id} style={{display:"flex",gap:8,alignItems:"center"}}><span style={{flex:1}}>{p.name}</span><button style={button} disabled={busy||step!=="ready"} onClick={()=>add(p.id,-1)}>−</button>{cart[p.id]}<button style={button} disabled={busy||step!=="ready"} onClick={()=>add(p.id,1)}>+</button></div>)}
      <button style={button} disabled={busy||scanning||step!=="ready"||!Object.values(cart).some(q=>q>0)} onClick={()=>setCart({})}>ล้างตะกร้าทดลอง</button>
      <button style={button} disabled>ชำระเงิน (ยังไม่เปิดใช้งาน)</button>
      <small>ราคาอ้างอิงเท่านั้น ยังไม่รองรับเงื่อนไขราคาส่ง หน่วยขาย ภาษี และการตัดสต๊อก</small>
    </section>
  </main>;
}
