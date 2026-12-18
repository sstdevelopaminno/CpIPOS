"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { wakeNativePrintAgent } from "@/lib/native-print-wake";
import { POS118_MAX_JOBS, POS118_UUID, type Pos118Document, type Pos118PrintStatus } from "@/lib/printing/pos118-checkout-print-status";

type Attempt = { orderId: string; orderNo: string; jobIds?: string[]; startedAt: number };
type Progress = { attempt: Attempt; status: Pos118PrintStatus };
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
  const begin = (orderId: string, orderNo: string, jobIds?: string[]) => {
    if (!enabled || !hasPos118NativePrintBridge()) return;
    const next = { orderId, orderNo, jobIds, startedAt: Date.now() };
    setProgress({ attempt: next, status: "waiting" });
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
    const finish = (status: Pos118PrintStatus) => {
      if (cancelled) return;
      setProgress({ attempt: active, status });
      if (status === "sent") timer = window.setTimeout(() => {
        if (!cancelled) { setAttempt(null); setProgress(null); }
      }, 2200);
    };
    const ids = active.jobIds ?? [];
    if (!POS118_UUID.test(active.orderId) || (document === "notice" &&
        (!ids.length || ids.length > POS118_MAX_JOBS || ids.some(id => !POS118_UUID.test(id)) || new Set(ids).size !== ids.length))) {
      timer = window.setTimeout(() => finish("unknown"), 0);
    } else {
      const params = new URLSearchParams({ order_id: active.orderId, document });
      for (const id of ids) params.append("job_id", id);
      const deadline = active.startedAt + MAX_WAIT_MS;
      const poll = async () => {
        if (cancelled) return;
        if (Date.now() >= deadline) { finish("unknown"); return; }
        controller = new AbortController();
        requestTimer = window.setTimeout(() => controller?.abort(), Math.max(1, Math.min(3000, deadline - Date.now())));
        try {
          const response = await fetch("/api/pos/checkout-print-status?" + params, { cache: "no-store", credentials: "include", signal: controller.signal });
          if (cancelled) return;
          if ([401, 403, 422].includes(response.status)) { finish("unknown"); return; }
          if (!response.ok) throw new Error("status_unavailable");
          const body = await response.json();
          if (cancelled) return;
          if (Date.now() >= deadline) { finish("unknown"); return; }
          const status = body?.data?.status as Pos118PrintStatus;
          if (!KNOWN.has(status)) throw new Error("status_invalid");
          if (TERMINAL.has(status)) { finish(status); return; }
          setProgress({ attempt: active, status });
          // Payment returns before its deferred job exists. Wake only once the actual
          // scoped receipt/notice is queued. A drawer job can hold the single native
          // worker; space bounded wakes beyond its processing window.
          // The native agent retains ownership of claim, serialization and ACK.
          const now = Date.now();
          if (status === "pending" && wakes < MAX_WAKES && now - lastWakeAt >= WAKE_GAP_MS) {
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

export function Pos118CheckoutPrintProgress({ document, current, onDismiss }: {
  document: Pos118Document; current: Progress | null; onDismiss: () => void;
}) {
  if (!current || typeof window === "undefined") return null;
  const { status, attempt } = current;
  const title = document === "receipt" ? "ใบเสร็จรับเงิน" : "ใบแจ้งชำระเงิน";
  const label = {
    waiting: "กำลังเตรียมคิวพิมพ์",
    pending: "ส่งเข้าคิวแล้ว กำลังรอเครื่องพิมพ์",
    printing: "กำลังส่งข้อมูลไปยังเครื่องพิมพ์",
    sent: "เครื่องยืนยันรับข้อมูลแล้ว",
    failed: "การพิมพ์ไม่สำเร็จ กรุณาตรวจเครื่องก่อนสั่งซ้ำ",
    unknown: "ยังยืนยันผลไม่ได้ กรุณาตรวจเครื่องก่อนสั่งซ้ำ"
  }[status];
  const done = TERMINAL.has(status);
  return createPortal(
    <div className="pointer-events-none fixed bottom-4 right-4 z-[10020] w-[min(330px,calc(100vw-32px))] rounded-2xl border border-slate-200 bg-white p-4 text-slate-900 shadow-2xl" role="status" aria-live="polite" data-pos118-checkout-print={document} data-print-status={status}>
       <div className="flex items-center gap-4">
         <svg className="h-14 w-14 shrink-0 text-blue-700" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
           <path d="M12 16V6h24v10M12 35H7V16h34v19h-5M12 28h24v14H12zM31 22h3M18 34h12"/>
         </svg>
         <div className="min-w-0"><div className="font-bold">{title} · {attempt.orderNo}</div><div className="mt-1 text-sm">{label}</div></div>
       </div>
       {!done ? <div className="mt-3 h-1 animate-pulse rounded bg-blue-500" aria-hidden="true"/> : null}
       <button type="button" onClick={onDismiss} className="pointer-events-auto mt-3 w-full rounded-lg border border-slate-300 py-2 text-sm font-semibold">ปิด</button>
    </div>, window.document.body
  );
}
