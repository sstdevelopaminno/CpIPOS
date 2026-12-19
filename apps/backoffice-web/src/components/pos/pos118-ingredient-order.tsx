"use client";

import { useEffect, useState, type ReactNode } from "react";
import { POS118_PRINT_SCOPE } from "@/lib/printing/pos118-checkout-print-status";
import { moveIngredientOrder, visibleIngredientOrder } from "./pos118-ingredient-order-utils";

const STORAGE_KEY = "pos_hua_ingredient_order_v1:" + POS118_PRINT_SCOPE.tenant_id + ":" + POS118_PRINT_SCOPE.branch_id + ":" + POS118_PRINT_SCOPE.device_code;
type Ingredient = { ingredient_id: string; name: string };

export function Pos118IngredientOrder<T extends Ingredient>({ enabled, ingredients, lang, children, storageKey = STORAGE_KEY }: {
  enabled: boolean; storageKey?: string; ingredients: T[]; lang: "th" | "en" | "lo"; children: (ordered: T[]) => ReactNode;
}) {
  const [saved, setSaved] = useState<string[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!enabled) { setEditing(false); setSaved(null); return; }
    try {
      const value: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
      setSaved(Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
      setError(false);
    } catch { setSaved([]); setError(true); }
  }, [enabled, storageKey]);
  if (!enabled) return children(ingredients);
  const th = lang !== "en";
  const available = ingredients.map(item => item.ingredient_id);
  const byId = new Map(ingredients.map(item => [item.ingredient_id, item]));
  const ordered = visibleIngredientOrder(available, saved ?? []).map(id => byId.get(id)!).filter(Boolean);
  function persist(next: string[]) {
    if (saved === null) return;
    try {
      if (next.length) window.localStorage.setItem(storageKey, JSON.stringify(next));
      else window.localStorage.removeItem(storageKey);
      setSaved(next);
      setError(false);
    } catch { setError(true); }
  }
  return <>
    {ingredients.length > 1 ? <div className="mt-2 flex flex-wrap items-center gap-2">
      <button type="button" className="posui-btn" aria-expanded={editing} disabled={saved === null} onClick={() => setEditing(current => !current)}>
        {editing ? (th ? "เสร็จแล้ว" : "Done") : (th ? "เรียงลำดับวัตถุดิบ" : "Reorder ingredients")}
      </button>
      {editing ? <button type="button" className="posui-btn" onClick={() => persist([])} disabled={saved === null}>{th ? "รีเซ็ตลำดับ" : "Reset order"}</button> : null}
    </div> : null}
    {error ? <p role="status" className="text-xs text-red-700">{th ? "บันทึกลำดับบนเครื่องไม่สำเร็จ" : "Could not save order on this device."}</p> : null}
    {editing && ingredients.length > 1 ? <div className="mt-2 grid gap-2">
      <small>{th ? "ลำดับนี้ใช้ร่วมกับเมนูที่มีวัตถุดิบเดียวกันบนเครื่องนี้" : "This order is shared across menus on this device."}</small>
      {ordered.map((item, index) => <div key={item.ingredient_id} className="flex items-center gap-2 rounded-lg border p-2">
        <strong className="min-w-0 flex-1">{item.name}</strong>
        <button type="button" className="posui-btn min-h-[44px]" disabled={saved === null || index === 0} aria-label={th ? "เลื่อน " + item.name + " ขึ้น" : "Move " + item.name + " up"} onClick={() => persist(moveIngredientOrder(saved ?? [], available, item.ingredient_id, -1))}>↑</button>
        <button type="button" className="posui-btn min-h-[44px]" disabled={saved === null || index === ordered.length - 1} aria-label={th ? "เลื่อน " + item.name + " ลง" : "Move " + item.name + " down"} onClick={() => persist(moveIngredientOrder(saved ?? [], available, item.ingredient_id, 1))}>↓</button>
      </div>)}
    </div> : children(ordered)}
  </>;
}
