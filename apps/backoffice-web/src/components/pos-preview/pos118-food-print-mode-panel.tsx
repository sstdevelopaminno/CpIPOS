"use client";

import { useEffect, useRef, useState } from "react";

type Mode = "kitchen" | "direct_print";
const URL = "/api/pos/pos118-food-print-mode";

export function Pos118FoodPrintModePanel({ th }: { th: boolean }) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [draft, setDraft] = useState<Mode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6000);
    void (async () => {
      try {
        const res = await fetch(URL, { cache: "no-store", signal: controller.signal });
        const body = await res.json();
        const value = body?.data?.mode;
        if (!res.ok || (value !== "kitchen" && value !== "direct_print")) throw new Error(body?.error?.message ?? "Load failed");
        if (active) { setMode(value); setDraft(value); }
      } catch {
        if (active) setError(th ? "โหลดโหมดการพิมพ์ไม่สำเร็จ กรุณาเปิดหน้าใหม่" : "Unable to load print mode. Reopen settings.");
      } finally { window.clearTimeout(timer); }
    })();
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [th]);

  async function save() {
    if (!draft || draft === mode || lock.current) return;
    lock.current = true; setBusy(true); setError(""); setSaved(false);
    try {
      const res = await fetch(URL, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: draft }), signal: AbortSignal.timeout(8000) });
      const body = await res.json();
      if (!res.ok || body?.data?.mode !== draft) throw new Error(body?.error?.message ?? "Save failed");
      setMode(draft); setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Save failed");
    } finally { lock.current = false; setBusy(false); }
  }

  return (
    <section className="mb-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" data-testid="pos118-food-print-mode-panel">
      <h2 className="text-lg font-black text-slate-950">{th ? "ระบบครัวและการพิมพ์ใบอาหาร" : "Kitchen display and food printing"}</h2>
      <p className="mt-1 text-sm text-slate-600">{th ? "เฉพาะเครื่อง POS-118 · ปิดบิลโต๊ะทั้งหมดก่อนเปลี่ยนโหมด" : "POS-118 only. Close all table bills before changing mode."}</p>
      <div className="mt-4 grid gap-3">
        {(["kitchen", "direct_print"] as const).map(value => (
          <label key={value} className={"flex items-center gap-3 rounded-xl border p-3 " + (draft === value ? "border-blue-600 bg-blue-50" : "border-slate-200")}>
            <input type="radio" name="pos118-food-print-mode" checked={draft === value} disabled={!mode || busy} onChange={() => { setDraft(value); setSaved(false); }} />
            <span>
              <strong className="block text-sm text-slate-900">{value === "kitchen" ? (th ? "เปิดหน้าจอครัว" : "Kitchen display") : (th ? "ปิดหน้าจอครัว · พิมพ์ใบอาหารโดยตรง" : "Print food slips without kitchen display")}</strong>
              <span className="text-xs text-slate-600">{value === "kitchen" ? (th ? "ยืนยันเข้าครัวและพิมพ์ตามเดิม" : "Keep the existing workflow.") : (th ? "บันทึกบิลและพิมพ์เฉพาะรายการเปลี่ยนแปลง ไม่แสดงป๊อปอัปส่งครัว" : "Save the bill and print changes without kitchen popups.")}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="mt-3 text-xs text-slate-600">{th ? "ไม่เปลี่ยนระบบชำระเงิน ใบเสร็จ หรือลิ้นชักเงิน การเปลี่ยนโหมดจะมีผลเมื่อเปิดหน้าขายใหม่" : "Payment, receipts and drawer are unchanged. Reopen the sales screen to apply."}</p>
      {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
      {saved && <p className="mt-2 text-sm text-emerald-700" role="status">{th ? "บันทึกแล้ว กรุณาเปิดหน้าขายใหม่" : "Saved. Reopen the sales screen."}</p>}
      <button type="button" disabled={!mode || !draft || draft === mode || busy} onClick={() => void save()} className="mt-4 rounded-xl bg-blue-600 px-4 py-2 font-bold text-white disabled:opacity-50">{busy ? (th ? "กำลังบันทึก…" : "Saving…") : (th ? "บันทึกโหมดการพิมพ์" : "Save print mode")}</button>
    </section>
  );
}
