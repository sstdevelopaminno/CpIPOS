"use client";

import { useRef } from "react";

type Props = { th: boolean; disabled: boolean; onFile: (file: File) => void; onPickerError: (message: string) => void };

export function SuphalakProductPhotoPicker({ th, disabled, onFile, onPickerError }: Props) {
  const gallery = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const t = (thai: string, en: string) => th ? thai : en;
  function openPicker(input: HTMLInputElement | null) {
    if (disabled || input?.disabled) return;
    if (!input) { onPickerError(t("ไม่พบช่องเลือกรูป กรุณาลองเปิดฟอร์มใหม่", "File picker unavailable. Reopen the form.")); return; }
    input.value = "";
    // Keep activation synchronous; no promise, timeout, or async fetch before the native picker.
    try {
      if (typeof input.showPicker === "function") input.showPicker();
      else input.click();
    } catch {
      try { input.click(); } catch {
        onPickerError(t("เครื่องนี้เปิดตัวเลือกรูปไม่ได้ กรุณาใช้ช่องเลือกไฟล์ด้านล่าง หรือเปิดผ่าน Chrome/Safari", "Unable to open the picker. Use the native file field below or Chrome/Safari."));
      }
    }
  }
  function selected(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!disabled && file) onFile(file);
  }
  const inputClass = "block min-h-11 w-full max-w-full rounded-lg border border-slate-300 p-1 text-xs file:mr-2 file:min-h-9 file:rounded-md file:border-0 file:bg-slate-100 file:px-2 file:font-semibold disabled:opacity-50";
  const buttonClass = "min-h-11 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-sm font-bold text-blue-800 disabled:opacity-50";
  return <div className="grid min-w-0 gap-2">
    <button type="button" disabled={disabled} className={buttonClass} onClick={() => openPicker(gallery.current)}>{t("เลือกรูปจากเครื่อง", "Choose photo")}</button>
    <input ref={gallery} type="file" aria-label={t("เลือกรูปจากเครื่องโดยตรง", "Choose photo directly")} accept="image/jpeg,image/png,image/webp" disabled={disabled} onChange={e => selected(e.currentTarget)} className={inputClass}/>
    <button type="button" disabled={disabled} className={buttonClass} onClick={() => openPicker(camera.current)}>{t("ถ่ายรูปสินค้า", "Take product photo")}</button>
    <input ref={camera} type="file" aria-label={t("เปิดกล้องโดยตรง", "Open camera directly")} accept="image/jpeg,image/png,image/webp" capture="environment" disabled={disabled} onChange={e => selected(e.currentTarget)} className={inputClass}/>
  </div>;
}
