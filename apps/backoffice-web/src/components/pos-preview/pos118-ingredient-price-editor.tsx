"use client";

import { useEffect, useRef, useState } from "react";

type PriceResponse = { data?: { price_satang?: number | null }; error?: { message?: string } };
const PRICE_URL = "/api/pos/pos118-ingredient-prices";
const PRICE_REQUEST_TIMEOUT_MS = 8000;

async function requestPrice(url: string, init: RequestInit, controller: AbortController) {
  const timer = setTimeout(() => controller.abort(), PRICE_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, credentials: "include", signal: controller.signal });
    const body: PriceResponse = await response.json();
    return { response, body };
  } finally {
    clearTimeout(timer);
  }
}

export function Pos118IngredientPriceEditor({ ingredientId }: { ingredientId: string }) {
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<"loading" | "ready" | "check" | "denied">("loading");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);
  const activeRequest = useRef<AbortController | null>(null);
  const saveLock = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    setStatus("loading");
    setBusy(false);
    setValue("");
    setMessage("");
    void requestPrice(PRICE_URL + "?id=" + encodeURIComponent(ingredientId), { cache: "no-store" }, controller)
      .then(({ response, body }) => {
        if (generation.current !== current) return;
        if (response.status === 403) {
          setStatus("denied");
          return;
        }
        const price = body.data?.price_satang;
        if (!response.ok || (price !== null && (!Number.isSafeInteger(price) || Number(price) < 0 || Number(price) > 9999999))) {
          throw new Error("ยังตรวจสอบราคาวัตถุดิบไม่ได้");
        }
        setValue(price === null ? "" : (Number(price) / 100).toFixed(2));
        setStatus("ready");
      })
      .catch(() => {
        if (generation.current === current) {
          setStatus("check");
          setMessage("ยังตรวจสอบราคาวัตถุดิบไม่ได้ กรุณาลองใหม่");
        }
      });
    return () => {
      ++generation.current;
      activeRequest.current?.abort();
      saveLock.current = false;
    };
  }, [ingredientId, reload]);

  async function save() {
    if (status !== "ready" || busy || saveLock.current) return;
    if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(value)) {
      setMessage("ระบุราคา 0 บาทขึ้นไป ไม่เกิน 2 ทศนิยม");
      return;
    }
    const current = generation.current;
    const priceSatang = Math.round(Number(value) * 100);
    const controller = new AbortController();
    activeRequest.current = controller;
    saveLock.current = true;
    setBusy(true);
    setMessage("");
    try {
      const { response, body } = await requestPrice(PRICE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: ingredientId, price_satang: priceSatang }),
      }, controller);
      if (generation.current !== current) return;
      if (!response.ok) throw new Error(body.error?.message ?? "บันทึกไม่สำเร็จ");
      if (body.data?.price_satang !== priceSatang) throw new Error("ยังยืนยันราคาที่บันทึกไม่ได้");
      setValue((priceSatang / 100).toFixed(2));
      setMessage("บันทึกแล้ว");
    } catch {
      if (generation.current === current) {
        // The write may have reached the server. Read back before another save; no automatic retry.
        setStatus("check");
        setMessage("ยังไม่ยืนยันผลการบันทึก กรุณาตรวจสอบราคาล่าสุดก่อนบันทึกใหม่");
      }
    } finally {
      if (generation.current === current) {
        saveLock.current = false;
        setBusy(false);
      }
    }
  }

  if (status === "denied") return null;
  if (status === "loading") return <span role="status" className="mt-2 block text-xs text-slate-500">กำลังตรวจสอบราคาเพิ่ม</span>;
  if (status === "check") return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <span role="status" className="text-xs text-amber-700">{message}</span>
      <button type="button" className="rounded border border-blue-400 p-2 text-xs text-blue-800" onClick={() => setReload((n) => n + 1)}>ตรวจสอบราคา</button>
    </div>
  );
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <label className="text-xs">ราคาเพิ่ม (บาท) <input aria-label="ราคาเพิ่มต่อหน่วย" className="w-24 rounded border border-slate-300 p-2" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} disabled={busy} /></label>
      <button type="button" className="rounded border border-blue-400 p-2 text-blue-800" onClick={() => void save()} disabled={busy}>{busy ? "กำลังบันทึก" : "บันทึก"}</button>
      {message ? <span role="status" className="text-xs">{message}</span> : null}
    </div>
  );
}
