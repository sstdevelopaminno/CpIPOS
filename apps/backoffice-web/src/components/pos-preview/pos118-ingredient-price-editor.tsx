"use client";

import { useEffect, useRef, useState } from "react";
import {
  type Pos118IngredientPriceAccess,
  parsePos118PriceBaht, formatPos118PriceBaht, readPos118PriceResult,
  confirmPos118PriceSave, runPos118PriceRequest
} from "@/lib/pos118/ingredient-price-editor-model";

type Props = {
  ingredientId: string;
  ingredientName: string;
  access: Pos118IngredientPriceAccess;
};

// Intentionally not mounted in the shared stock table. A future verified server
// scope will expose one selected ingredient and supply its authenticated adapter.
export function Pos118IngredientPriceEditor(props: Props) {
  return <SelectedIngredientEditor key={props.ingredientId} {...props} />;
}
function SelectedIngredientEditor({ ingredientId, ingredientName, access }: Props) {
  const [status, setStatus] = useState<"closed" | "loading" | "ready" | "saving" | "check">("closed");
  const [value, setValue] = useState("");
  const [message, setMessage] = useState("");
  const currentRequest = useRef<AbortController | null>(null);
  const generation = useRef(0);

  useEffect(() => () => {
    generation.current += 1;
    currentRequest.current?.abort();
    currentRequest.current = null;
  }, []);

  function begin() {
    if (currentRequest.current) return null;
    const controller = new AbortController();
    currentRequest.current = controller;
    return { controller, version: ++generation.current };
  }
  function end(controller: AbortController, version: number) {
    if (generation.current === version && currentRequest.current === controller) {
      currentRequest.current = null;
    }
  }
  async function read() {
    const request = begin();
    if (!request) return;
    const { controller, version } = request;
    setStatus("loading");
    setMessage("");
    setValue("");
    try {
      const raw = await runPos118PriceRequest(signal => access.read(ingredientId, signal), controller);
      if (generation.current !== version) return;
      const price = readPos118PriceResult(raw);
      setValue(formatPos118PriceBaht(price));
      setStatus("ready");
      setMessage(price === null ? "ยังไม่ได้กำหนดราคาเพิ่ม" : "");
    } catch {
      if (generation.current === version) {
        setStatus("check");
        setMessage("ยังตรวจสอบราคาไม่ได้ กรุณาตรวจสอบใหม่");
      }
    } finally { end(controller, version); }
  }
  async function save() {
    if (status !== "ready" || currentRequest.current) return;
    const expected = parsePos118PriceBaht(value);
    if (expected === null) {
      setMessage("ระบุราคา 0 บาทขึ้นไป ไม่เกิน 2 ตำแหน่งทศนิยม");
      return;
    }
    const request = begin();
    if (!request) return;
    const { controller, version } = request;
    setStatus("saving");
    setMessage("");
    try {
      const raw = await runPos118PriceRequest(signal => access.save(ingredientId, expected, signal), controller);
      if (generation.current !== version) return;
      setValue(formatPos118PriceBaht(confirmPos118PriceSave(raw, expected)));
      setStatus("ready");
      setMessage("บันทึกราคาแล้ว");
    } catch {
      // The write might already have committed. Never auto-repeat it.
      if (generation.current === version) {
        setStatus("check");
        setMessage("ยังไม่ยืนยันผลการบันทึก กรุณาตรวจสอบราคาล่าสุดก่อนบันทึกใหม่");
      }
    } finally { end(controller, version); }
  }
  function close() {
    if (currentRequest.current) return;
    setStatus("closed");
    setValue("");
    setMessage("");
  }
  const busy = status === "loading" || status === "saving";
  if (status === "closed") {
    return <button type="button" className="rounded border border-blue-300 px-3 py-2 text-sm text-blue-800"
      onClick={() => void read()}>ตั้งราคาเพิ่ม</button>;
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {status === "loading" ? <span role="status">กำลังตรวจสอบราคาเพิ่ม</span> : null}
      {status === "ready" || status === "saving" ? <>
        <label className="text-sm">{ingredientName} ราคาเพิ่ม (บาท)
          <input aria-label={ingredientName + " ราคาเพิ่มต่อหน่วย"} inputMode="decimal"
            className="ml-2 w-24 rounded border border-slate-300 p-2"
            value={value} disabled={busy} onChange={e => setValue(e.target.value)} />
        </label>
        <button type="button" disabled={busy} className="rounded border border-blue-300 px-3 py-2 text-sm text-blue-800"
          onClick={() => void save()}>{status === "saving" ? "กำลังบันทึก" : "บันทึก"}</button>
      </> : null}
      {status === "check" ? <button type="button" className="rounded border border-blue-300 px-3 py-2 text-sm"
        onClick={() => void read()}>ตรวจสอบราคาล่าสุด</button> : null}
      <button type="button" disabled={busy} className="rounded border border-slate-300 px-3 py-2 text-sm"
        onClick={close}>ปิด</button>
      {message ? <span role="status" className="text-sm text-slate-700">{message}</span> : null}
    </div>
  );
}
