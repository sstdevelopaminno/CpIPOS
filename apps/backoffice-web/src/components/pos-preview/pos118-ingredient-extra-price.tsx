"use client";

import { useEffect, useId, useState } from "react";

const API = "/api/backoffice/stock/pos118-extra-price";
const REQUEST_TIMEOUT_MS = 8_000;

export function Pos118IngredientExtraPrice({ ingredientId, th }: { ingredientId: string; th: boolean }) {
  const inputId = useId();
  const [rate, setRate] = useState<number | null>(null);
  const [value, setValue] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    setReady(false); setError(""); setNotice("");
    void (async () => {
      try {
        const r = await fetch(API + "?ingredient_id=" + encodeURIComponent(ingredientId), { cache: "no-store", signal: controller.signal });
        const body = await r.json();
        if (!r.ok || !body.data || !("rate_satang" in body.data)) throw Error("load");
        if (disposed) return;
        if (controller.signal.aborted) throw Error("timeout");
        const next = body.data.rate_satang as number | null;
        setRate(next); setValue(next === null ? "" : String(next / 100)); setReady(true);
      } catch {
        if (!disposed) setError(th ? "โหลดราคาขายเพิ่มไม่สำเร็จ" : "Could not load surcharge.");
      } finally {
        window.clearTimeout(timer);
      }
    })();
    return () => { disposed = true; window.clearTimeout(timer); controller.abort(); };
  }, [ingredientId, reload, th]);

  const parsed = /^\d+(?:\.\d{1,2})?$/.test(value.trim()) ? Math.round(Number(value) * 100) : NaN;
  const valid = Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 100000;
  async function save() {
    if (!ready || busy || !valid || parsed === rate) return;
    setBusy(true); setError(""); setNotice("");
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const r = await fetch(API, { method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ingredient_id: ingredientId, rate_satang: parsed, expected_rate_satang: rate }) });
      const body = await r.json();
      if (!r.ok || body.data?.rate_satang !== parsed) {
        const code = body.error?.code;
        if (code === "ingredient_rate_open_orders") {
          setError(th ? "กรุณาปิดหรือยกเลิกบิลที่ค้างก่อนเปลี่ยนราคา" : "Finish or cancel pending orders first.");
          return;
        }
        // A conflict or unconfirmed write requires an explicit fresh read.
        setReady(false);
        throw Error("save");
      }
      setRate(parsed); setValue(String(parsed / 100));
      setNotice(th ? "บันทึกราคาขายเพิ่มแล้ว" : "Surcharge saved.");
    } catch {
      setReady(false);
      setError(th ? "ยืนยันการบันทึกราคาไม่ได้ กรุณาโหลดราคาใหม่" : "Save not confirmed. Reload the price.");
    } finally { window.clearTimeout(timer); setBusy(false); }
  }
  return <section className="mt-2 grid gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">
    <label htmlFor={inputId} className="font-bold text-slate-800">{th ? "ราคาขายเพิ่ม (บาท/ชุด)" : "Extra portion selling price (THB)"}</label>
    <p className="text-xs text-slate-600">{th ? "เส้นชุดแรกอยู่ในราคาสินค้า ชุดถัดไปคิดตามราคานี้ ไม่ใช่ต้นทุนรับเข้า" : "First portion included; additional portions use this selling price, not stock cost."}</p>
    <div className="flex flex-wrap items-center gap-2">
      <input id={inputId} type="number" min="0" max="1000" step="0.01" inputMode="decimal" value={value}
        onChange={e => { setValue(e.target.value); setNotice(""); }} disabled={!ready || busy}
        placeholder={th ? "ยังไม่กำหนด" : "Not configured"} className="min-h-10 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3" />
      <button type="button" disabled={!ready || busy || !valid || parsed === rate} onClick={() => void save()}
        className="min-h-10 rounded-lg bg-blue-700 px-3 font-bold text-white disabled:opacity-50">{busy ? (th ? "กำลังบันทึก..." : "Saving…") : (th ? "บันทึกราคา" : "Save price")}</button>
    </div>
    {!ready && !error ? <p role="status" className="text-xs text-slate-600">{th ? "กำลังโหลดราคา..." : "Loading price…"}</p> : null}
    {error ? <div role="alert" className="text-xs text-red-700">{error} {!ready ? <button type="button" className="underline" onClick={() => setReload(n => n + 1)}>{th ? "โหลดใหม่" : "Reload"}</button> : null}</div> : null}
    {notice ? <p role="status" className="text-xs font-semibold text-emerald-700">{notice}</p> : null}
  </section>;
}
