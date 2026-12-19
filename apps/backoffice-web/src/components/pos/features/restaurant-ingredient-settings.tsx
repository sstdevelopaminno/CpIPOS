"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { RESTAURANT_THUMBNAIL_LIMIT } from "@/lib/custom-restaurant/ingredient-settings";

type Ingredient = {
  id: string; name: string; unit: string; is_choice: boolean; extra_price_satang: number | null;
  sort_order: number; revision: number; image_url: string | null; has_image: boolean;
};

async function optimizeThumbnail(source: File): Promise<File> {
  if (!["image/webp", "image/jpeg", "image/png"].includes(source.type) || source.size > 10 * 1024 * 1024) throw new Error("invalid_image");
  const url = URL.createObjectURL(source);
  try {
    const img = document.createElement("img");
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve(); img.onerror = () => reject(new Error("invalid_image")); img.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight || img.naturalWidth > 10000 || img.naturalHeight > 10000) throw new Error("invalid_image");
    const canvas = document.createElement("canvas");
    const ratio = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("invalid_image");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.82));
    if (!blob || blob.size > RESTAURANT_THUMBNAIL_LIMIT || !["image/webp", "image/jpeg", "image/png"].includes(blob.type)) throw new Error("image_too_large");
    return new File([blob], "ingredient-thumbnail", { type: blob.type });
  } finally { URL.revokeObjectURL(url); }
}

function IngredientEditor({ item, th, onSaved }: { item: Ingredient; th: boolean; onSaved: () => void }) {
  const [choice, setChoice] = useState(item.is_choice);
  const [price, setPrice] = useState(item.extra_price_satang === null ? "" : (item.extra_price_satang / 100).toFixed(2));
  const [sort, setSort] = useState(String(item.sort_order));
  const [image, setImage] = useState<File | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function save() {
    if (busy) return;
    setMessage("");
    if ((price && !/^\d{1,6}(\.\d{1,2})?$/.test(price)) || !/^\d{1,5}$/.test(sort)) {
      setMessage(th ? "กรอกราคาและลำดับให้ถูกต้อง" : "Enter a valid price and sort order."); return;
    }
    setBusy(true);
    try {
      const data = new FormData();
      const [whole, fraction = ""] = price.split(".");
      const satang = price === "" ? "" : String(Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
      data.set("ingredient_id", item.id);
      data.set("expected_revision", String(item.revision));
      data.set("is_choice", String(choice));
      data.set("extra_price_satang", satang);
      data.set("sort_order", sort);
      data.set("remove_image", String(removeImage));
      if (image) data.set("image", await optimizeThumbnail(image));
      const response = await fetch("/api/pos/custom-restaurant/ingredients", { method: "POST", body: data, cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 409 ? "conflict" : "save_failed");
      onSaved();
    } catch (error) {
      setMessage(error instanceof Error && error.message === "conflict" ? (th ? "ข้อมูลเปลี่ยนจากเครื่องอื่น กรุณาโหลดใหม่" : "Settings changed on another terminal. Reload.") : (th ? "บันทึกไม่สำเร็จ ตรวจข้อมูลและรูปภาพแล้วลองอีกครั้ง" : "Unable to save. Check settings and image, then retry."));
    } finally { setBusy(false); }
  }
  return <article className="grid gap-3 rounded-xl border bg-white p-4 sm:grid-cols-[72px_1fr]">
    <div className="flex h-[72px] w-[72px] items-center justify-center overflow-hidden rounded-lg bg-slate-100">
      {!removeImage && item.image_url ? <Image src={item.image_url} alt={item.name} width={72} height={72} unoptimized className="h-full w-full object-cover" /> : <span className="text-xs text-slate-500">{th ? "ไม่มีรูป" : "No image"}</span>}
    </div>
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-bold">{item.name} <small className="font-normal text-slate-500">{item.unit}</small></h2>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={choice} disabled={busy} onChange={event => setChoice(event.target.checked)} />{th ? "ใช้เป็นตัวเลือกหน้าขาย" : "Cashier choice"}</label>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-sm font-medium">{th ? "ราคาเพิ่ม/ส่วน (บาท)" : "Extra / portion (THB)"}<input className="mt-1 w-full rounded-lg border p-2" inputMode="decimal" value={price} disabled={busy} placeholder={th ? "ยังไม่กำหนด" : "Not set"} onChange={event => setPrice(event.target.value)} /></label>
        <label className="text-sm font-medium">{th ? "ลำดับแสดง" : "Sort order"}<input className="mt-1 w-full rounded-lg border p-2" inputMode="numeric" value={sort} disabled={busy} onChange={event => setSort(event.target.value)} /></label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="min-w-0 flex-1 text-sm">{th ? "รูปวัตถุดิบ" : "Ingredient image"}<input className="mt-1 block w-full text-xs" type="file" accept="image/webp,image/jpeg,image/png" disabled={busy || removeImage} onChange={event => setImage(event.target.files?.[0] ?? null)} /></label>
        {item.has_image ? <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={removeImage} disabled={busy} onChange={event => {setRemoveImage(event.target.checked); if (event.target.checked) setImage(null);}} />{th ? "ลบรูป" : "Remove image"}</label> : null}
        <button type="button" disabled={busy} onClick={() => void save()} className="min-h-11 rounded-lg bg-blue-700 px-4 font-bold text-white disabled:opacity-50">{busy ? (th ? "กำลังบันทึก..." : "Saving...") : (th ? "บันทึก" : "Save")}</button>
      </div>
      {message ? <p role="alert" className="text-sm text-red-700">{message}</p> : null}
    </div>
  </article>;
}

export function RestaurantIngredientSettings({ th, branchId }: { th: boolean; branchId: string }) {
  const [items, setItems] = useState<Ingredient[]>([]);
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void (async () => {
      try {
        const response = await fetch(`/api/pos/custom-restaurant/ingredients?page=${page}`, { cache: "no-store", signal: controller.signal });
        const body = await response.json();
        if (!response.ok || body?.data?.branch_id !== branchId || !Array.isArray(body.data.ingredients)) throw new Error("load_failed");
        if (active) { setItems(body.data.ingredients); setMore(body.data.has_more === true); setError(false); }
      } catch {
        if (active) { setItems([]); setError(true); }
      } finally { if (active) setLoading(false); }
    })();
    return () => { active = false; controller.abort(); };
  }, [page, reload, branchId]);
  function refresh() { setLoading(true); setReload(current => current + 1); }
  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-slate-600">{th ? "ช่องว่าง = ยังไม่กำหนดราคา · 0 = เพิ่มฟรี" : "Blank = not configured; 0 = free extra."}</p>
      <button type="button" onClick={refresh} disabled={loading} className="min-h-10 rounded-lg border px-4">{th ? "โหลดใหม่" : "Reload"}</button>
    </div>
    {loading ? <p role="status">{th ? "กำลังโหลด..." : "Loading..."}</p> : error ? <p role="alert" className="text-red-700">{th ? "ยังไม่สามารถโหลดการตั้งค่าวัตถุดิบ" : "Ingredient settings unavailable."}</p> : <>
      {items.length ? items.map(item => <IngredientEditor key={`${branchId}:${item.id}:${item.revision}`} item={item} th={th} onSaved={() => setReload(current => current + 1)} />) : <p>{th ? "ไม่พบวัตถุดิบ" : "No ingredients"}</p>}
      <div className="flex items-center justify-between gap-2">
        <button type="button" disabled={page === 0} onClick={() => {setLoading(true); setPage(current => current - 1);}} className="min-h-10 rounded-lg border px-4 disabled:opacity-40">{th ? "ก่อนหน้า" : "Previous"}</button>
        <span>{page + 1}</span>
        <button type="button" disabled={!more} onClick={() => {setLoading(true); setPage(current => current + 1);}} className="min-h-10 rounded-lg border px-4 disabled:opacity-40">{th ? "ถัดไป" : "Next"}</button>
      </div>
    </>}
  </section>;
}
