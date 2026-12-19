"use client";

import { useEffect, useRef, useState } from "react";
import { BrowserMultiFormatReader } from "@zxing/library";

/** Single scan per opening; exact SKU resolution is performed by the parent. */
export default function MobileCounterScanner({ onScan, onClose }: { onScan: (value: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    let delivered = false;
    let stream: MediaStream | null = null;
    const reader = new BrowserMultiFormatReader();
    const stop = () => {
      reader.reset();
      stream?.getTracks().forEach(track => track.stop());
    };
    async function start() {
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !video.current) {
          throw new Error("camera_unavailable");
        }
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (cancelled || !video.current) { stop(); return; }
        await reader.decodeFromStream(stream, video.current, result => {
          if (cancelled || delivered || !result) return;
          delivered = true;
          const value = result.getText();
          stop();
          onScan(value);
        });
        if (cancelled || delivered) stop();
      } catch {
        stop();
        if (!cancelled && !delivered) setError("เปิดกล้องไม่ได้ กรุณาอนุญาตกล้องหรือใช้เครื่องยิงบาร์โค้ด / กรอกรหัส");
      }
    }
    void start();
    return () => { cancelled = true; stop(); };
  }, [onScan]);
  return <section aria-label="กล้องสแกนบาร์โค้ด" style={{display:"grid",gap:8}}>
    <video ref={video} muted playsInline style={{width:"100%",maxHeight:280,background:"#102b49"}} />
    <p role="status">{error || "เล็งกล้องไปที่บาร์โค้ดสินค้า"}</p>
    <button type="button" onClick={onClose} style={{padding:12}}>ปิดกล้อง</button>
  </section>;
}
