"use client";

import { useEffect, useState } from "react";
import { calculatePos118IngredientSurcharge } from "@/lib/pos118-ingredient-surcharge";
import { runPos118PriceRequest } from "@/lib/pos118/ingredient-price-editor-model";
import { parsePos118Choices, changePos118Choice, resolvePos118Choices, type Pos118Choice, type Pos118ChoiceSelection } from "@/lib/pos118/ingredient-choice-model";

type Props = { productId: string; onCancel: () => void; onSelect: (selection: Pos118ChoiceSelection[]) => void };
// Unmounted candidate: only the future verified POS-118 popup may instantiate it.
// It cannot write an order, stock, cart, price, payment or printer job.
export function Pos118IngredientChoicePicker(props: Props) {
  return <Picker key={props.productId} {...props} />;
}
function Picker({ productId, onCancel, onSelect }: Props) {
  const [catalog, setCatalog] = useState<Pos118Choice[]>([]);
  const [items, setItems] = useState<Pos118ChoiceSelection[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setState("loading"); setCatalog([]); setItems([]);
    void runPos118PriceRequest(async signal => {
      const response = await fetch("/api/pos/pos118-ingredient-choices?product_id=" + encodeURIComponent(productId), {
        credentials: "same-origin", cache: "no-store", signal
      });
      if (!response.ok) throw new Error("choice_unavailable");
      const body = await response.json();
      if (body?.error !== null || body?.data?.product_id !== productId.toLowerCase()) throw new Error("choice_response_invalid");
      return parsePos118Choices(body.data.choices);
    }, controller).then(value => {
      if (live) { setCatalog(value); setState("ready"); }
    }).catch(() => { if (live) setState("error"); });
    return () => { live = false; controller.abort(); };
  }, [productId, attempt]);
  const resolved = resolvePos118Choices(items, catalog);
  const extra = resolved === null ? null : calculatePos118IngredientSurcharge(resolved);
  const money = (satang: number) => (satang / 100).toFixed(2);
  return <section aria-label="เลือกวัตถุดิบ" className="space-y-3">
    {state === "loading" && <p role="status">กำลังตรวจสอบรายการและราคา...</p>}
    {state === "error" && <div role="alert">ตรวจสอบรายการไม่ได้ <button type="button" onClick={() => setAttempt(n => n + 1)}>ลองใหม่</button></div>}
    {state === "ready" && <>
      <p>วัตถุดิบส่วนแรกรวมในราคาอาหารแล้ว</p>
      {catalog.map(choice => {
        const count = items.find(item => item.ingredient_id === choice.ingredient_id)?.quantity ?? 0;
        return <div key={choice.ingredient_id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2">
          <div><p>{choice.name}</p><p>{choice.price_satang === null ? "ยังไม่ได้ตั้งราคาเพิ่ม" : "เพิ่ม " + money(choice.price_satang) + " บาท/ส่วน"}</p></div>
          <div className="flex items-center gap-3">
            <button type="button" aria-label={"ลด " + choice.name} disabled={!count} onClick={() => setItems(current => changePos118Choice(current, catalog, choice.ingredient_id, -1))}>−</button>
            <span aria-live="polite">{count}</span>
            <button type="button" aria-label={"เพิ่ม " + choice.name} disabled={count >= 99} onClick={() => setItems(current => changePos118Choice(current, catalog, choice.ingredient_id, 1))}>+</button>
          </div>
        </div>;
      })}
      <p aria-live="polite">{extra === null ? "กรุณาให้ผู้จัดการตั้งราคาเพิ่มก่อน" : "ราคาเพิ่มโดยประมาณ " + money(extra) + " บาท"}</p>
    </>}
    <div className="flex justify-end gap-3">
      <button type="button" onClick={onCancel}>ยกเลิก</button>
      <button type="button" disabled={state !== "ready" || items.length === 0 || extra === null} onClick={() => {
        if (state === "ready" && items.length > 0 && extra !== null) onSelect(items.map(item => ({ ...item })));
      }}>เลือกวัตถุดิบ</button>
    </div>
  </section>;
}
