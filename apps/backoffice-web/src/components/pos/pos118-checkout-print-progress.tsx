"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { wakeNativePrintAgent } from "@/lib/native-print-wake";
import { POS118_MAX_JOBS, POS118_UUID, type Pos118Document, type Pos118PrintStatus } from "@/lib/printing/pos118-checkout-print-status";

type Attempt = { orderId: string; orderNo: string; jobIds?: string[]; drawerExpected: boolean; startedAt: number };
type Progress = { attempt: Attempt; status: Pos118PrintStatus; drawerStatus?: Pos118PrintStatus };
const MAX_WAIT_MS = 24000;
const POLL_MS = 850;
const MAX_WAKES = 5;
const WAKE_GAP_MS = 2500;
const TERMINAL = new Set<Pos118PrintStatus>(["sent", "failed", "unknown"]);
const KNOWN = new Set<Pos118PrintStatus>(["waiting", "pending", "printing", "sent", "failed", "unknown"]);

export function hasPos118NativePrintBridge(): boolean {
  if (typeof window === "undefined") return false;
  const runtime = window as Window & { CpiposPrint?: { notifyPrintQueued?: () => void }; CpIPOSWindowsRuntime?: unknown };
  return !runtime.CpIPOSWindowsRuntime && typeof runtime.CpiposPrint?.notifyPrintQueued === "function";
}

export function usePos118CheckoutPrint(enabled: boolean, document: Pos118Document) {
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [dismissed, setDismissed] = useState<Attempt | null>(null);
  const begin = (orderId: string, orderNo: string, jobIds?: string[], drawerExpected = false) => {
    if (!enabled || (document === "receipt" && !hasPos118NativePrintBridge())) return;
    if (document === "kitchen" && (!hasPos118NativePrintBridge() || jobIds?.length)) return;
    const next = { orderId, orderNo, jobIds, drawerExpected: document === "receipt" && drawerExpected, startedAt: Date.now() };
    setProgress({ attempt: next, status: "waiting", drawerStatus: next.drawerExpected ? "waiting" : undefined });
    setAttempt(next);
  };
  const dismiss = () => { setDismissed(attempt); };
  useEffect(() => {
    if (!enabled || !attempt) return;
    // Only active, successful document requests are observed; no background or idle polling.
    const active = attempt;
    let cancelled = false;
    let timer: number | undefined;
    let requestTimer: number | undefined;
    let controller: AbortController | undefined;
    let wakes = 0;
    let lastWakeAt = 0;
    let lastStatus: Pos118PrintStatus = "waiting";
    let lastDrawerStatus: Pos118PrintStatus | undefined = active.drawerExpected ? "waiting" : undefined;
    const finish = (status: Pos118PrintStatus, drawerStatus = lastDrawerStatus) => {
      if (cancelled) return;
      setProgress({ attempt: active, status, drawerStatus });
      if (status === "sent" && (!drawerStatus || drawerStatus === "sent")) timer = window.setTimeout(() => {
        if (!cancelled) { setAttempt(null); setProgress(null); }
      }, 6000);
    };
    const finishTimeout = () => finish(TERMINAL.has(lastStatus) ? lastStatus : "unknown",
      lastDrawerStatus && !TERMINAL.has(lastDrawerStatus) ? "unknown" : lastDrawerStatus);
    const ids = active.jobIds ?? [];
    if (!POS118_UUID.test(active.orderId) || (document === "notice" &&
        (!ids.length || ids.length > POS118_MAX_JOBS || ids.some(id => !POS118_UUID.test(id)) || new Set(ids).size !== ids.length))) {
      timer = window.setTimeout(() => finish("unknown", active.drawerExpected ? "unknown" : undefined), 0);
    } else {
      const params = new URLSearchParams({ order_id: active.orderId, document });
      if (active.drawerExpected) params.set("include_drawer", "1");
      for (const id of ids) params.append("job_id", id);
      const deadline = active.startedAt + MAX_WAIT_MS;
      const poll = async () => {
        if (cancelled) return;
        if (Date.now() >= deadline) { finishTimeout(); return; }
        controller = new AbortController();
        requestTimer = window.setTimeout(() => controller?.abort(), Math.max(1, Math.min(3000, deadline - Date.now())));
        try {
          const response = await fetch("/api/pos/checkout-print-status?" + params, { cache: "no-store", credentials: "include", signal: controller.signal });
          if (cancelled) return;
          if ([401, 403, 422].includes(response.status)) { finish("unknown", active.drawerExpected ? "unknown" : undefined); return; }
          if (!response.ok) throw new Error("status_unavailable");
          const body = await response.json();
          if (cancelled) return;
          if (Date.now() >= deadline) { finishTimeout(); return; }
          const status = body?.data?.status as Pos118PrintStatus;
          if (!KNOWN.has(status)) throw new Error("status_invalid");
          lastStatus = status;
          if (active.drawerExpected) {
            const drawer = body?.data?.drawer_status as Pos118PrintStatus;
            lastDrawerStatus = KNOWN.has(drawer) ? drawer : "unknown";
          }
          if (TERMINAL.has(status) && (!lastDrawerStatus || TERMINAL.has(lastDrawerStatus))) {
            finish(status, lastDrawerStatus); return;
          }
          setProgress({ attempt: active, status, drawerStatus: lastDrawerStatus });
          // Payment returns before its deferred job exists. Wake only once the actual
          // scoped receipt/notice is queued. A drawer job can hold the single native
          // worker; space bounded wakes beyond its processing window.
          // The native agent retains ownership of claim, serialization and ACK.
          const now = Date.now();
          if ((status === "pending" || lastDrawerStatus === "pending") && wakes < MAX_WAKES && now - lastWakeAt >= WAKE_GAP_MS) {
            wakes += 1;
            lastWakeAt = now;
            wakeNativePrintAgent();
          }
        } catch {
          // Unavailable state is not evidence of failure; never enqueue or replay.
        } finally {
          if (requestTimer !== undefined) window.clearTimeout(requestTimer);
        }
        if (!cancelled) timer = window.setTimeout(() => void poll(), Math.min(POLL_MS, Math.max(0, deadline - Date.now())));
      };
      void poll();
    }
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      if (requestTimer !== undefined) window.clearTimeout(requestTimer);
      controller?.abort();
    };
  }, [enabled, attempt, document]);
  // Never display old-scope results when the cashier switches station.
  const current = enabled && attempt && progress?.attempt === attempt ? progress : null;
  return { begin, dismiss, current, visible: current && dismissed !== current.attempt ? current : null };
}

/** Illustrates the requested action, never a physical sensor confirmation. */
export function Pos118DrawerIllustration({ phase, className = "h-20 w-28" }: {
  phase: "ready" | "sending" | "sent" | "unknown"; className?: string;
}) {
  const extended = phase === "sending" || phase === "sent";
  return (
    <svg className={className + " shrink-0"} viewBox="0 0 200 132" fill="none"
      aria-hidden="true" focusable="false" data-pos118-drawer-illustration={phase}>
      <style>{`@keyframes pos118DrawerSlide { from { transform: translateY(-18px) scaleY(.52); opacity: .7; } to { transform: translateY(0) scaleY(1); opacity: 1; } }
        @media (prefers-reduced-motion: no-preference) { .pos118-drawer-sliding { transform-box: fill-box; transform-origin: center top; animation: pos118DrawerSlide 520ms cubic-bezier(.2,.8,.2,1) both; } }`}</style>
      <path d="M17 30 37 12h126l20 18Z" fill="#606c79"/>
      <rect x="17" y="30" width="166" height="79" rx="8" fill="#303943"/>
      {extended ? <>
        <rect x="27" y="53" width="146" height="43" rx="2" fill="#1b232c"/>
        <g className={phase === "sending" ? "pos118-drawer-sliding" : undefined}>
          <path d="M27 62h146l18 43H9Z" fill="#697582"/>
          <path d="m34 67 27 0-3 21H23Zm34 0h28l1 21H64Zm34 0h28l7 21h-33Zm34 0h27l11 21h-32Z" fill="#27313a"/>
          <path d="m38 72 19 0-2 11H31Zm32 0h22l1 11H69Zm35 0h22l4 11h-25Zm35 0h19l6 11h-22Z" fill="#a4bdab"/>
          <path d="M70 72h22l1 11H69Zm70 0h19l6 11h-22Z" fill="#c8a5a5"/>
          <rect x="9" y="105" width="182" height="20" rx="4" fill="#46515c"/>
          <rect x="80" y="111" width="40" height="4" rx="2" fill="#b5c1ca"/>
        </g>
      </> : <>
        <rect x="25" y="56" width="150" height="43" rx="4" fill="#46515c" stroke="#8995a0"/>
        <rect x="75" y="66" width="50" height="5" rx="2.5" fill="#bfcbd4"/>
        <circle cx="100" cy="82" r="5" fill="#bfcbd4"/>
        <rect x="99" y="79.5" width="2" height="5" rx="1" fill="#37424d"/>
      </>}
    </svg>
  );
}

export function Pos118CheckoutPrintProgress({ document, current, onDismiss, inline = false, preparingOrderNo }: {
  document: Pos118Document; current: Progress | null; onDismiss: () => void; inline?: boolean; preparingOrderNo?: string | null;
}) {
  if ((!current && !preparingOrderNo) || (!inline && typeof window === "undefined")) return null;
  const status = preparingOrderNo ? "waiting" : current!.status;
  const orderNo = preparingOrderNo ?? current!.attempt.orderNo;
  const drawerStatus = current?.drawerStatus;
  const title = document === "receipt" ? "ใบเสร็จรับเงิน" : document === "kitchen" ? "ใบครัวที่บันทึกในบิล" : "ใบแจ้งชำระเงิน";
  const label = {
    waiting: "กำลังเตรียมคิวพิมพ์",
    pending: "ส่งเข้าคิวแล้ว กำลังรอเครื่องพิมพ์",
    printing: "กำลังส่งข้อมูลไปยังเครื่องพิมพ์",
    sent: document === "kitchen" ? "เครื่องตอบรับใบครัวที่พบแล้ว กรุณาตรวจใบครัวรอบล่าสุดและกระดาษจริง" : "ส่งข้อมูลแล้ว กรุณาตรวจว่ากระดาษออกครบ",
    failed: "การพิมพ์ไม่สำเร็จ กรุณาตรวจเครื่องก่อนสั่งซ้ำ",
    unknown: "ยังยืนยันผลไม่ได้ กรุณาตรวจเครื่องก่อนสั่งซ้ำ"
  }[status];
  const drawerLabel = drawerStatus ? {
    waiting: "กำลังรอคำสั่งเก๊ะ", pending: "ส่งคำสั่งเข้าคิวแล้ว",
    printing: "กำลังเปิดลิ้นชัก… (กำลังส่งคำสั่ง)", sent: "ส่งคำสั่งแล้ว · โปรดตรวจว่าเก๊ะเปิดจริง",
    failed: "ส่งคำสั่งไม่สำเร็จ", unknown: "ยังยืนยันผลไม่ได้ · ตรวจเก๊ะก่อนสั่งซ้ำ"
  }[drawerStatus] : null;
  const done = TERMINAL.has(status) && (!drawerStatus || TERMINAL.has(drawerStatus));
  const card = (
    <div className={inline ? "my-2 rounded-xl border border-slate-200 bg-white p-3 text-slate-900" : "pointer-events-none fixed top-4 left-1/2 -translate-x-1/2 z-[10020] w-[min(330px,calc(100vw-32px))] rounded-2xl border border-slate-200 bg-white p-4 text-slate-900 shadow-2xl"} role="status" aria-live="polite" data-pos118-checkout-print={document} data-print-status={status}>
       <div className="flex items-center gap-4">
         <svg className="h-14 w-14 shrink-0 text-blue-700" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
           <path d="M12 16V6h24v10M12 35H7V16h34v19h-5M12 28h24v14H12zM31 22h3M18 34h12"/>
         </svg>
         <div className="min-w-0"><div className="font-bold">{title} · {orderNo}</div><div className="mt-1 text-sm">{label}</div></div>
       </div>
       {drawerLabel ? <div className="mt-3 flex items-center gap-3 border-t border-slate-200 pt-3">
         <Pos118DrawerIllustration phase={drawerStatus === "sent" ? "sent" : drawerStatus === "pending" || drawerStatus === "printing" ? "sending" : drawerStatus === "waiting" ? "ready" : "unknown"} className="h-14 w-20"/>
         <div className="text-sm"><strong>เก๊ะเก็บเงิน</strong><div>{drawerLabel}</div></div>
       </div> : null}
       {!done ? <div className="mt-3 h-1 animate-pulse rounded bg-blue-500" aria-hidden="true"/> : null}
       {!preparingOrderNo && (!inline || done) ? <button type="button" onClick={onDismiss} className="pointer-events-auto mt-3 ml-auto block w-fit rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold">ปิด</button> : null}
    </div>
  );
  return inline ? card : createPortal(card, window.document.body);
}
