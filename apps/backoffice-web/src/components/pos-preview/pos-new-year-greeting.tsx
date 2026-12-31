"use client";

import Image from "next/image";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import {
  claimNewYearGreeting,
  isNewYearGreetingEligible,
  NEW_YEAR_AUTO_HIDE_MS,
  NEW_YEAR_END,
} from "@/lib/pos/new-year-greeting";
import styles from "./pos-new-year-greeting.module.css";

const BURSTS = [
  { x: "16%", y: "19%", delay: "0ms" },
  { x: "84%", y: "22%", delay: "220ms" },
  { x: "22%", y: "79%", delay: "680ms" },
  { x: "79%", y: "76%", delay: "960ms" },
] as const;

export function PosNewYearGreeting() {
  const pathname = usePathname();
  const [activePath, setActivePath] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    if (!isNewYearGreetingEligible(pathname, Date.now())) return;

    let showTimer: number | undefined;
    let hideTimer: number | undefined;

    const show = () => {
      if (document.visibilityState !== "visible" || showTimer !== undefined) return;
      showTimer = window.setTimeout(() => {
        const now = Date.now();
        if (document.visibilityState !== "visible") {
          showTimer = undefined;
          return;
        }
        if (!isNewYearGreetingEligible(pathname, now)) return;
        try {
          if (!claimNewYearGreeting(window.localStorage)) return;
        } catch {
          return; // Accessing localStorage itself may throw in a restricted WebView.
        }
        setActivePath(pathname);
        const duration = Math.min(NEW_YEAR_AUTO_HIDE_MS, NEW_YEAR_END - now);
        hideTimer = window.setTimeout(() => setActivePath(null), duration);
        document.removeEventListener("visibilitychange", show);
      }, 250);
    };

    // Defer decorative work until after initial POS render; never await loading.
    document.addEventListener("visibilitychange", show);
    show();
    return () => {
      window.clearTimeout(showTimer);
      window.clearTimeout(hideTimer);
      document.removeEventListener("visibilitychange", show);
      setActivePath(null);
    };
  }, [pathname]);

  if (!activePath || activePath !== pathname) return null;

  return (
    <aside className={styles.overlay} aria-label="สวัสดีปีใหม่ 2570">
      <div className={styles.fireworks} aria-hidden="true">
        {BURSTS.map((burst) => (
          <div
            key={burst.delay}
            className={styles.burst}
            style={{ left: burst.x, top: burst.y, "--burst-delay": burst.delay } as CSSProperties}
          >
            {Array.from({ length: 10 }, (_, index) => (
              <span
                key={index}
                className={styles.spoke}
                style={{ "--angle": `${index * 36}deg` } as CSSProperties}
              />
            ))}
          </div>
        ))}
      </div>
      <div className={styles.card}>
        {imageFailed ? (
          <div className={styles.fallback} role="status">
            <strong>สวัสดีปีใหม่ 2570</strong>
            <span>Happy New Year 2027</span>
            <span>บริษัท คัตติ้ง พอยท์ อินโนเวชั่น จำกัด</span>
          </div>
        ) : (
          <Image
            src="/seasonal/new-year-2027.webp"
            width={780}
            height={780}
            alt="สวัสดีปีใหม่ 2570 ขอให้ทุกท่านมีความสุข สุขภาพแข็งแรง ประสบความสำเร็จ บริษัท คัตติ้ง พอยท์ อินโนเวชั่น จำกัด"
            className={styles.image}
            loading="eager"
            unoptimized
            draggable={false}
            onError={() => setImageFailed(true)}
          />
        )}
        <button type="button" className={styles.close} onClick={() => setActivePath(null)} aria-label="ปิดคำอวยพรปีใหม่">
          ปิด
        </button>
      </div>
    </aside>
  );
}
