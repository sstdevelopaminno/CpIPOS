"use client";

import { useIsPosSupportedViewport } from "@/lib/viewport-hooks";
import { HuaOrientationChoices, useHuaOrientation } from "./hua-pos-orientation";

type Props = {
  lang: "th" | "en";
};

export function PosViewportGuard({ lang }: Props) {
  const viewport = useIsPosSupportedViewport();
  const orientation = useHuaOrientation();
  const supported = orientation.enabled && orientation.mode === "portrait" ? orientation.portraitActive : viewport.supported;
  if (!viewport.hasSize || supported) return null;

  const isThai = lang === "th";
  const portrait = orientation.enabled && orientation.mode === "portrait";
  const title = portrait ? (isThai ? "กรุณาหมุนหน้าจอเป็นแนวตั้ง" : "Please rotate your device to portrait mode") : (isThai ? "กรุณาหมุนหน้าจอเป็นแนวนอน" : "Please rotate your device to landscape mode");
  const subtitle = portrait ? (isThai ? "Please rotate your device to portrait mode" : "กรุณาหมุนหน้าจอเป็นแนวตั้ง") : isThai
    ? "Please rotate your device to landscape mode"
    : "กรุณาหมุนหน้าจอเป็นแนวนอน";
  const description = orientation.enabled ? (isThai ? "เลือกแนวหน้าจอที่เหมาะกับเครื่องนี้ โดยไม่เปลี่ยนข้อมูลการขายหรือสิทธิ์" : "Choose the device layout without changing sales data or permissions.") : isThai
    ? "ระบบ POS ออกแบบมาสำหรับใช้งานแนวนอน เพื่อให้แสดงเมนู รายการขาย และการชำระเงินได้ครบถ้วน"
    : "The POS workspace is designed for landscape use so menus, cart, sales lists, and payment actions stay visible.";
  const status = viewport.isNarrow
    ? isThai
      ? "ขนาดหน้าจอนี้แคบเกินไปสำหรับการใช้งาน POS"
      : "This screen is too narrow for POS usage."
    : isThai
      ? "ตรวจพบหน้าจอแนวตั้ง"
      : "Portrait viewport detected.";

  return (
    <div className="pos-viewport-guard" role="alertdialog" aria-modal="true" aria-labelledby="pos-viewport-guard-title">
      <section className="pos-viewport-guard__card">
        <div className="pos-viewport-guard__icon" aria-hidden="true">
          <svg width="92" height="92" viewBox="0 0 92 92" fill="none">
            <rect x="28" y="11" width="36" height="70" rx="9" stroke="currentColor" strokeWidth="5" />
            <rect x="22" y="25" width="48" height="42" rx="8" fill="currentColor" opacity="0.12" />
            <path d="M16 52c4 14 17 24 32 24 9 0 17-3 23-9" stroke="currentColor" strokeWidth="5" strokeLinecap="round" />
            <path d="M70 79l2-13-13 2" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <p className="pos-viewport-guard__status">{status}</p>
        <h1 id="pos-viewport-guard-title">{title}</h1>
        <p className="pos-viewport-guard__subtitle">{subtitle}</p>
        <p className="pos-viewport-guard__description">{description}</p>
        <div className="pos-viewport-guard__size">
          {viewport.width} x {viewport.height}
        </div>
        {orientation.enabled ? <div className="mt-3 w-full"><HuaOrientationChoices th={isThai} /></div> : null}
      </section>
    </div>
  );
}
