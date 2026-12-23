"use client";

import { useState, type ReactNode } from "react";
import { parsePosItemNotes } from "@/lib/pos-item-notes";

type FoodReviewItem = { cart_line_id?: string; product_id: string; name: string; quantity: number; notes?: string | null };

/** Review the current cart and delegate visible cart-line removal to the existing cart controller. No confirm/print/dispatch action. */
export function Pos118FoodReview({ items, lang, tableCode, onRemove, children }: {
  items: readonly FoodReviewItem[];
  lang: "th" | "en" | "lo";
  tableCode: string | null;
  onRemove: (cartLineId: string) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const th = lang !== "en";
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);
  return <>
    {open ? (
      <section className="min-h-0 min-w-0 flex flex-col gap-2 rounded-xl border border-orange-200 bg-white p-3" aria-label={th ? "ตรวจรายการอาหาร" : "Review food items"}>
        <header className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-sm font-bold">{tableCode ? (th ? `โต๊ะ ${tableCode}` : `Table ${tableCode}`) : (th ? "กลับบ้าน" : "Takeaway")}</strong>
          <span className="text-sm font-bold">{itemCount} {th ? "ชาม / รายการ" : "items"}</span>
        </header>
        <p className="m-0 text-xs text-amber-800" role="status">{th ? "ดูรายการในตะกร้าปัจจุบันเท่านั้น ยังไม่ได้ยืนยันพิมพ์หรือส่งครัวจากหน้านี้" : "Current cart only. This view does not confirm, print or dispatch food."}</p>
        <div className="grid min-h-0 max-h-[35dvh] gap-2 overflow-y-auto overscroll-contain" tabIndex={0}>
          {items.map((item, index) => {
            const notes = parsePosItemNotes(item.notes);
            const special = item.cart_line_id?.startsWith(`${item.product_id}:special:`) === true;
            return <article key={`${item.cart_line_id ?? item.product_id}:${index}`} className="min-w-0 rounded-lg border border-slate-200 p-2">
              <div className="flex items-start gap-2">
                <span className="shrink-0 rounded bg-orange-50 px-2 py-1 text-sm font-bold text-orange-800">{item.quantity} ×</span>
                <div className="min-w-0 flex-1">
                  <strong className="block break-words text-sm">{item.name}{special ? (th ? " (พิเศษ)" : " (Special)") : ""}</strong>
                  {notes.optionNotes ? <p className="m-0 whitespace-pre-wrap break-words text-sm">{th ? "วัตถุดิบ/ตัวเลือก: " : "Options: "}{notes.optionNotes}</p> : null}
                  {notes.detailNote ? <p className="m-0 whitespace-pre-wrap break-words text-sm font-semibold">{th ? "หมายเหตุ: " : "Notes: "}{notes.detailNote}</p> : null}
                </div>
                <button type="button" className="posui-btn min-h-[44px] shrink-0 border border-red-200 px-3 text-sm font-bold text-red-700" aria-label={`${th ? "ลบ" : "Remove"} ${item.name}`} onClick={() => onRemove(item.cart_line_id ?? item.product_id)}>{th ? "ลบ" : "Remove"}</button>
              </div>
            </article>;
          })}
        </div>
      </section>
    ) : children}
    <button type="button" className="posui-btn min-h-[44px] w-full shrink-0 border border-orange-300 font-bold" data-pos118-food-review="true" aria-expanded={open} onClick={() => setOpen(current => !current)}>
      {open ? (th ? "กลับไปแก้ไขตะกร้า" : "Back to cart") : (th ? "ตรวจรายการอาหาร" : "Review food items")}
    </button>
  </>;
}
