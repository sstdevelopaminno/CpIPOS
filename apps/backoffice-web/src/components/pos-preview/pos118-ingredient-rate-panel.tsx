"use client";

import { useState } from "react";
import { fetchWithTimeout } from "@/lib/client-fetch";
import { parseIngredientRateBaht } from "@/lib/pos/pos118-ingredient-rate-policy";
import type { Pos118IngredientRateRow } from "@/lib/pos/pos118-ingredient-rate-policy";

const endpoint = "/api/backoffice/stock/ingredient-portion-prices";
type Envelope = { data?: { rates: Pos118IngredientRateRow[] } | null; error?: { message?: string } | null };

export function Pos118IngredientRatePanel({th}: {th: boolean}) {
  const [open, setOpen] = useState(false);
  const [rates, setRates] = useState<Pos118IngredientRateRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  function applyRates(rows: Pos118IngredientRateRow[]) {
    setRates(rows);
    setDrafts(Object.fromEntries(rows.map(row => [row.ingredientId,
      row.rateSatang === null ? "" : (row.rateSatang / 100).toFixed(2)])));
  }

  async function requestRates(options?: RequestInit) {
    const response = await fetchWithTimeout(endpoint, options ?? {method:"GET", cache:"no-store"}, 15000);
    const body = await response.json() as Envelope;
    if (!response.ok || body.error || !Array.isArray(body.data?.rates)) {
      throw new Error(body.error?.message ?? (th ? "ไม่สามารถโหลดหรือบันทึกราคาได้" : "Unable to load or save prices."));
    }
    return body.data.rates;
  }

  async function load() {
    setOpen(true);
    setBusy(true);
    setError("");
    setNotice("");
    try { applyRates(await requestRates()); }
    catch { setError(th ? "ไม่สามารถโหลดราคาขายเพิ่ม กรุณาลองใหม่" : "Unable to load extra prices. Retry."); setRates([]); }
    finally { setBusy(false); }
  }

  async function save(row: Pos118IngredientRateRow) {
    setError("");
    setNotice("");
    const priceBaht = drafts[row.ingredientId] ?? "";
    try { parseIngredientRateBaht(priceBaht); }
    catch { setError(th ? "ราคาต้องเป็นตัวเลขตั้งแต่ 0 บาท ทศนิยมไม่เกิน 2 ตำแหน่ง หรือเว้นว่างหากยังไม่ตั้ง" : "Enter a nonnegative price with at most two decimals, or leave blank if unset."); return; }
    setBusy(true);
    try {
      const saved = await requestRates({
        method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({ingredientId:row.ingredientId, priceBaht, expectedRevision:row.revision}),
      });
      // Preserve unsaved drafts on other rows; refresh only the saved input.
      const updated = saved.find(rate => rate.ingredientId === row.ingredientId);
      if (!updated) throw new Error("MISSING_RATE");
      // Keep other rows' original revision: another editor's updates must
      // cause a conflict, not silently adopt a revision for an unsaved draft.
      setRates(previous => previous.map(existing => existing.ingredientId === row.ingredientId ? updated : existing));
      setDrafts(previous => ({...previous, [row.ingredientId]: updated.rateSatang === null ? "" : (updated.rateSatang / 100).toFixed(2)}));
      setNotice(th ? "บันทึกราคาขายเพิ่มแล้ว" : "Extra selling price saved.");
    } catch {
      setError(th ? "ยังยืนยันการบันทึกไม่ได้ กรุณาโหลดราคาใหม่ก่อนลองอีกครั้ง" : "Save not confirmed. Reload before retrying.");
      // Disable saves until an authoritative reload after stale or ambiguous writes.
      setRates([]);
    } finally { setBusy(false); }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-900">{th ? "ราคาขายเพิ่มของวัตถุดิบ (เส้น)" : "Extra selling price (noodles)"}</h3>
        <button type="button" disabled={busy} onClick={() => open ? setOpen(false) : void load()} className="rounded-lg border border-blue-600 px-3 py-2 text-sm font-semibold text-blue-700 disabled:opacity-50">
          {open ? (th ? "ปิด" : "Close") : (th ? "ตั้งราคาต่อชุด" : "Set price per portion")}
        </button>
      </div>
      {open ? <div className="mt-3 space-y-3">
        <p className="text-xs text-slate-600">{th ? "เส้นชุดแรกอยู่ในราคาขาย กำหนดราคาเพิ่มต่อชุดแยกจากต้นทุนและสต๊อก เว้นว่างหากยังไม่กำหนดราคา" : "First portion is included. Set the selling price per extra portion separately from cost and stock. Blank means unset."}</p>
        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
        {notice ? <p role="status" className="text-sm text-emerald-700">{notice}</p> : null}
        {busy ? <p role="status" className="text-sm text-slate-600">{th ? "กำลังดำเนินการ…" : "Working…"}</p> : null}
        {rates.map(row => <div key={row.ingredientId} className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
          <div className="min-w-28 flex-1">
            <label className="block text-sm font-semibold" htmlFor={`rate-${row.ingredientId}`}>{row.name}</label>
            <span className="text-xs text-slate-500">{row.rateSatang === null ? (th ? "ยังไม่กำหนด" : "Unset") : `${(row.rateSatang / 100).toFixed(2)} ${th ? "บาท/ชุด" : "THB/portion"}`}</span>
          </div>
          <input id={`rate-${row.ingredientId}`} className="w-28 rounded-lg border border-slate-300 px-3 py-2 text-sm" type="text" inputMode="decimal"
            placeholder={th ? "บาท/ชุด" : "THB/portion"} value={drafts[row.ingredientId] ?? ""} disabled={busy}
            onChange={event => setDrafts(previous => ({...previous,[row.ingredientId]:event.target.value}))}/>
          <button type="button" onClick={() => void save(row)} disabled={busy} className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{th ? "บันทึก" : "Save"}</button>
        </div>)}
        <button type="button" onClick={() => void load()} disabled={busy} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">{th ? "โหลดราคาใหม่" : "Reload prices"}</button>
      </div> : null}
    </section>
  );
}
