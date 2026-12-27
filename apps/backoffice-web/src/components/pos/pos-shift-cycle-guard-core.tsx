"use client";
import {useOpticalShiftReconciliation} from "@/lib/optical/use-shift-reconciliation";
import {opticalPrintRuntimeHeaders} from "@/lib/printing/optical-runtime-printer-binding";
import {wakeNativePrintAgent} from "@/lib/native-print-wake";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import {
  SHIFT_BILL_RECOVERY_STORAGE_KEY, SHIFT_BILL_RECOVERY_GRACE_MS,
  isShiftBillRecoveryGraceActive, newShiftBillRecoveryGrace, shiftBillRecoveryHref
} from "@/lib/pos-shift-bill-recovery";
import { resolveOpticalDailyShift, type OpticalCountry } from "@/lib/pos-optical-daily-shift";
import {
  resolveShiftCycle,
  resolveShiftGuardPhase,
  slotLabel,
  slotWindowLabel,
  type ShiftGuardPhase, type ShiftCycle
} from "@/lib/pos-shift-schedule";

type Lang = "th" | "en";

type OpticalGuardPolicy={
  enabled:boolean;country:OpticalCountry|null;timeZone:string|null;automaticClosureReady:boolean;
};

function resolveAuthorizedShiftCycle(openedAt:string,policy:OpticalGuardPolicy|null):ShiftCycle|null {
  // Fail closed while IT rights are loading: never auto-close an Optical
  // day shift using the food afternoon/night deadline.
  if(!policy)return null;
  if(!policy.enabled)return resolveShiftCycle(openedAt);
  if(!policy.country||!policy.timeZone)return null;
  const day=resolveOpticalDailyShift({
    openedAt,country:policy.country,approvedTimeZone:policy.timeZone
  });
  return day ? {
    slot:"daily",openedAt:day.openedAt,endAt:day.cutoffAt,
    warningAt:day.warningAt,autoCloseAt:day.autoCloseAt,nextSlot:"daily"
  }:null;
}

type SessionResponse = {
  data?: {
    optical_shift_policy?:OpticalGuardPolicy;
    pos118_manual_shift?:boolean;
    shift: {
      id: string;
      status: string;
      opened_at: string;
      closed_at: string | null;
      metrics?: {
        order_count: number;
        cancelled_order_count: number;
        sales_total: number;
        cash_total: number;
        transfer_total: number;
      } | null;
    } | null;
    has_active_shift: boolean;
    role?: string | null;
  } | null;
  error?: { code?: string; message?: string } | null;
};

type ShiftOpenBillBlocker = {
  order_id?: string | null;
  order_no?: string | null;
  table_id?: string | null;
  table_code?: string | null;
  status?: string | null;
  total?: number | string | null;
};

type ApiBody = {
  data?: unknown;
  error?: { code?: string; message?: string; count?: number; blockers?: ShiftOpenBillBlocker[] } | null;
} | null;

const POS_SESSION_EVENT_NAME = "pos-session-current-updated";
const SHIFT_MUTATION_TIMEOUT_MS = 60_000;

type VisualViewportFrame = {
  left: number;
  top: number;
  width: number;
  height: number;
};

function readVisualViewportFrame(): VisualViewportFrame {
  const viewport = window.visualViewport;
  if (viewport) {
    return {
      left: viewport.offsetLeft,
      top: viewport.offsetTop,
      width: viewport.width,
      height: viewport.height
    };
  }
  return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
}

function formatDateTime(value: string, lang: Lang) {
  const d = new Date(value);
  if (Number.isNaN(d.valueOf())) return value;
  return d.toLocaleString(lang === "th" ? "th-TH" : "en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

function formatOpenBillBlockers(blockers: ShiftOpenBillBlocker[] | null | undefined, lang: Lang) {
  if (!blockers?.length) return null;
  const details = blockers
    .slice(0, 5)
    .map((blocker) => {
      const order = blocker.order_no ?? blocker.order_id ?? "unknown order";
      const table = blocker.table_code ?? blocker.table_id ?? "unknown table";
      const status = blocker.status ?? "open";
      const totalValue = Number(blocker.total ?? NaN);
      const total = Number.isFinite(totalValue) ? formatMoney(totalValue, lang) : "-";
      return `${order} / Table ${table} / ${status} / ${total}`;
    })
    .join("; ");
  return lang === "th"
    ? `Open bill blocking shift close: ${details}`
    : `Open bill blocking shift close: ${details}`;
}

function formatOpenBillTarget(blocker: ShiftOpenBillBlocker | null | undefined) {
  if (!blocker) return "";
  const table = blocker.table_code ?? blocker.table_id ?? "";
  const order = blocker.order_no ?? blocker.order_id ?? "";
  if (table && order) return `${table} / ${order}`;
  return table || order;
}

function formatMoney(value: number, lang: Lang) {
  return new Intl.NumberFormat(lang === "th" ? "th-TH" : "en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(value);
}

function localizeShiftError(message: string, lang: Lang) {
  const normalized = message.toLowerCase();
  if (lang !== "th") return message;

  const openBillMatch = normalized.match(/please clear\s+(\d+)\s+open bill\(s\) before closing shift(?:\s*\(([^)]+)\))?/i);
  if (openBillMatch) {
    const count = openBillMatch[1] ?? "0";
    const bills = openBillMatch[2] ? ` (${openBillMatch[2]})` : "";
    return `กรุณาเคลียร์บิลที่ยังเปิดอยู่ ${count} บิลก่อนปิดกะ${bills}`;
  }

  const openTableMatch = normalized.match(/please clear\s+(\d+)\s+open table bill session\(s\) before closing shift/i);
  if (openTableMatch) {
    return `กรุณาปิดหรือชำระบิลโต๊ะที่ยังเปิดอยู่ ${openTableMatch[1] ?? "0"} รายการก่อนปิดกะ`;
  }

  if (normalized.includes("unpaid") || normalized.includes("open bill")) {
    return "ยังมีบิลที่ยังไม่ปิด กรุณาเคลียร์บิลก่อนปิดกะ";
  }

  if (normalized.includes("mismatch")) {
    return "ยอดเงินสดไม่ตรงกัน กรุณาตรวจสอบยอดก่อนปิดกะ";
  }

  if (normalized.includes("request_timeout")) {
    return "ระบบใช้เวลานานเกินไป กรุณาลองอีกครั้ง";
  }

  return message;
}

async function fetchJsonWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const body = (await response.json().catch(() => null)) as ApiBody;
    return { response, body };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("request_timeout");
    }
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

class ShiftGuardApiError extends Error {
  code: string | null;
  blockers: ShiftOpenBillBlocker[];

  constructor(code: string | null | undefined, message: string, blockers?: ShiftOpenBillBlocker[]) {
    super(message);
    this.name = "ShiftGuardApiError";
    this.code = code ?? null;
    this.blockers = blockers ?? [];
  }
}

export function PosShiftCycleGuard({ lang }: { lang: Lang }) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<null | "continue" | "clear_continue" | "close" | "autoclose">(null);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shiftBlockerCode, setShiftBlockerCode] = useState<string | null>(null);
  const [shiftBlockers, setShiftBlockers] = useState<ShiftOpenBillBlocker[]>([]);
  const [dismissedBlockerShiftId, setDismissedBlockerShiftId] = useState<string | null>(null);
  const [phase, setPhase] = useState<ShiftGuardPhase>("on_time");
  const [opticalPolicy,setOpticalPolicy]=useState<OpticalGuardPolicy|null>(null);
  const [opticalPending,setOpticalPending]=useState<{shiftId:string;count:number;blockers:ShiftOpenBillBlocker[]}|null>(null);
  const [opticalPendingFailed,setOpticalPendingFailed]=useState(false);
  const [opticalPendingRefresh,setOpticalPendingRefresh]=useState(0);
  const opticalPolicyRef=useRef<OpticalGuardPolicy|null>(null);
  // The cashier explicitly opens/closes this register. The server midnight worker owns overdue closure.
  const [pos118ManualShift,setPos118ManualShift]=useState<boolean|null>(null);
  const pos118ManualShiftRef=useRef<boolean|null>(null);
  const [shift, setShift] = useState<{
    id: string;
    opened_at: string;
    status: string;
    metrics: {
      order_count: number;
      cancelled_order_count: number;
      sales_total: number;
      cash_total: number;
      transfer_total: number;
    };
  } | null>(null);
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [closingCash, setClosingCash] = useState("");
  const [managerPin, setManagerPin] = useState("");
  const [visualViewportFrame, setVisualViewportFrame] = useState<VisualViewportFrame | null>(null);
  const autoCloseRunRef = useRef<string | null>(null);
  const loadStateInFlightRef = useRef(false);

  const copy = useMemo(
    () =>
      lang === "th"
        ? {
            title: "แจ้งเตือนปิดกะ",
            subtitle: "รอบกะปัจจุบันสิ้นสุดแล้ว กรุณาเลือกการดำเนินการ",
            continueLabel: "ต่อกะ",
            closeLabel: "ปิดกะ",
            logoutLabel: "ออกจากระบบ",
            closeNowTitle: "ปิดกะตอนนี้",
            closeNowDesc: "กรอกเงินสดปลายกะเพื่อบันทึกและปิดรอบขาย",
            closingCash: "เงินสดปลายกะ",
            confirmClose: "ยืนยันปิดกะ",
            print: "พิมพ์รายงาน",
            cancel: "ยกเลิก",
            autoClosing: "ระบบกำลังปิดกะอัตโนมัติ โดยคงการเข้าสู่ระบบไว้",
            urgentHint: "เกินเวลาแล้ว กรุณาปิดกะทันที",
            logoutHint: "หลังปิดกะ ระบบจะพาไปหน้าเลือกสาขาอัตโนมัติ",
            closingProgress: "กำลังปิดกะและออกจากหน้าขาย...",
            continuingProgress: "กำลังต่อกะและเตรียมหน้าขาย...",
            clearOpenBillsLabel: "เคลียร์บิลค้างและต่อกะ",
            clearOpenBillsProgress: "กำลังเคลียร์บิลค้างและต่อกะ...",
            clearOpenBillsCloseLabel: "เคลียร์บิลค้างและปิดกะ",
            clearOpenBillsCloseProgress: "กำลังเคลียร์บิลค้างและปิดกะ...",
            manageOpenBillLabel: "ไปจัดการบิล",
            requestTimeout: "ระบบใช้เวลานานเกินไป กรุณาลองอีกครั้ง",
            managerApprovalRequired: "กะนี้ค้างนานเกินไป ต้องใช้ PIN ผู้จัดการหรือเจ้าของร้าน",
            managerPinLabel: "PIN ผู้จัดการ/เจ้าของ",
            managerPinPlaceholder: "กรอก PIN เพื่ออนุมัติ",
            invalidClosingCash: "กรุณากรอกเงินสดปลายกะให้ถูกต้อง",
            unknownError: "ดำเนินการไม่สำเร็จ",
            opened: "เริ่มกะ",
            windowEnded: "ครบเวลา",
            cashSales: "ยอดขายเงินสด",
            transferSales: "ยอดโอน",
            cashStatus: "สถานะเงินสด",
            waitingCashInput: "รอกรอกเงินสด",
            balanced: "ผ่าน",
            short: "ติดลบ",
            over: "เกิน"
          }
        : {
            title: "Shift Close Reminder",
            subtitle: "Current shift window has ended. Please choose an action.",
            continueLabel: "Continue shift",
            closeLabel: "Close shift",
            logoutLabel: "Sign out",
            closeNowTitle: "Close Shift",
            closeNowDesc: "Enter closing cash to save and close this shift.",
            closingCash: "Closing cash",
            confirmClose: "Confirm close",
            print: "Print report",
            cancel: "Cancel",
            autoClosing: "System is auto-closing this shift and keeping your POS session active.",
            urgentHint: "Shift window has ended. Please close this shift now.",
            logoutHint: "After shift close, you will be redirected to branch selection.",
            closingProgress: "Closing shift and leaving sales screen...",
            continuingProgress: "Continuing shift and preparing sales screen...",
            clearOpenBillsLabel: "Clear open bills and continue",
            clearOpenBillsProgress: "Clearing open bills and continuing shift...",
            clearOpenBillsCloseLabel: "Clear open bills and close",
            clearOpenBillsCloseProgress: "Clearing open bills and closing shift...",
            manageOpenBillLabel: "Manage bill",
            requestTimeout: "Request took too long. Please try again.",
            managerApprovalRequired: "This overdue shift can be closed automatically without manager approval.",
            managerPinLabel: "Manager / owner PIN",
            managerPinPlaceholder: "Enter approval PIN",
            invalidClosingCash: "Please enter a valid closing cash amount.",
            unknownError: "Unable to complete request.",
            opened: "Opened",
            windowEnded: "Window ended",
            cashSales: "Cash sales",
            transferSales: "Transfer sales",
            cashStatus: "Cash status",
            waitingCashInput: "Waiting for cash input",
            balanced: "Balanced",
            short: "Short",
            over: "Over"
          },
    [lang]
  );

  useEffect(() => {
    if (!error || shiftBlockerCode === "shift_has_open_bills") return;
    const timeout = window.setTimeout(() => setError(null), 4200);
    return () => window.clearTimeout(timeout);
  }, [error, shiftBlockerCode]);
  // Keep the 5-minute recovery window across POS route transitions/reloads.
  // This only hides the reminder while the user resolves the bill: server-side
  // shift/payment/stock guards remain authoritative and unchanged.
  useEffect(() => {
    if (!shift?.id) return;
    try {
      const raw = window.sessionStorage.getItem(SHIFT_BILL_RECOVERY_STORAGE_KEY);
      const saved: unknown = raw ? JSON.parse(raw) : null;
      if (isShiftBillRecoveryGraceActive(saved, shift.id)) {
        setDismissedBlockerShiftId(shift.id);
      } else if (raw) {
        window.sessionStorage.removeItem(SHIFT_BILL_RECOVERY_STORAGE_KEY);
      }
    } catch {
      // Storage unavailability must never block access to the POS.
    }
  }, [shift?.id]);

  useEffect(() => {
    if (!dismissedBlockerShiftId) return;
    let graceMs = SHIFT_BILL_RECOVERY_GRACE_MS;
    try {
      const raw = window.sessionStorage.getItem(SHIFT_BILL_RECOVERY_STORAGE_KEY);
      const saved: unknown = raw ? JSON.parse(raw) : null;
      if (isShiftBillRecoveryGraceActive(saved, dismissedBlockerShiftId)) {
        graceMs = Math.max(0, (saved as { expiresAt: number }).expiresAt - Date.now());
      }
    } catch {
      // Keep an in-memory fallback.
    }
    const timeout = window.setTimeout(() => {
      setDismissedBlockerShiftId(null);
      try {
        window.sessionStorage.removeItem(SHIFT_BILL_RECOVERY_STORAGE_KEY);
      } catch {
        // Safe no-op.
      }
    }, graceMs);
    return () => window.clearTimeout(timeout);
  }, [dismissedBlockerShiftId]);

  useEffect(() => {
    let animationFrame = 0;
    const viewport = window.visualViewport;
    const updateViewportFrame = () => {
      window.cancelAnimationFrame(animationFrame);
      animationFrame = window.requestAnimationFrame(() => {
        setVisualViewportFrame(readVisualViewportFrame());
      });
    };

    updateViewportFrame();
    window.addEventListener("resize", updateViewportFrame);
    window.addEventListener("orientationchange", updateViewportFrame);
    viewport?.addEventListener("resize", updateViewportFrame);
    viewport?.addEventListener("scroll", updateViewportFrame);
    return () => {
      window.cancelAnimationFrame(animationFrame);
      window.removeEventListener("resize", updateViewportFrame);
      window.removeEventListener("orientationchange", updateViewportFrame);
      viewport?.removeEventListener("resize", updateViewportFrame);
      viewport?.removeEventListener("scroll", updateViewportFrame);
    };
  }, []);

  const cycle=useMemo(()=>shift && pos118ManualShift === false
    ? resolveAuthorizedShiftCycle(shift.opened_at,opticalPolicy):null,[shift,opticalPolicy,pos118ManualShift]);

  const applySessionState = useCallback((sessionData: SessionResponse["data"]) => {
    // Some legacy session-change events omit the policy. Keep the last verified
    // IT policy rather than assuming the food schedule when such events fire.
    if(sessionData?.optical_shift_policy) {
      opticalPolicyRef.current=sessionData.optical_shift_policy;
      setOpticalPolicy(sessionData.optical_shift_policy);
    }
    if (typeof sessionData?.pos118_manual_shift === "boolean") {
      pos118ManualShiftRef.current=sessionData.pos118_manual_shift;
      setPos118ManualShift(sessionData.pos118_manual_shift);
    }
    const activeShift = sessionData?.has_active_shift && sessionData.shift?.status === "open" ? sessionData.shift : null;
    if (!activeShift) {
      setShift(null);
      setPhase("on_time");
      setDismissedBlockerShiftId(null);
      setLoading(false);
      return;
    }
    setShift((current) => ({
      id: activeShift.id,
      opened_at: activeShift.opened_at,
      status: activeShift.status,
      metrics: activeShift.metrics ??
        (current?.id === activeShift.id ? current.metrics : {
          order_count: 0,
          cancelled_order_count: 0,
          sales_total: 0,
          cash_total: 0,
          transfer_total: 0
        })
    }));
    const nextCycle=pos118ManualShiftRef.current === false
      ? resolveAuthorizedShiftCycle(activeShift.opened_at,opticalPolicyRef.current):null;
    setPhase(nextCycle ? resolveShiftGuardPhase(nextCycle) : "on_time");
    setLoading(false);
  }, []);

  const toErrorMessage = useCallback(
    (unknownError: unknown) => {
      if (unknownError instanceof Error && unknownError.message === "request_timeout") return copy.requestTimeout;
      if (unknownError instanceof ShiftGuardApiError && unknownError.code === "shift_has_open_bills") {
        if (opticalPolicyRef.current?.enabled) {
          const numbers=unknownError.blockers.map(b=>b.order_no??b.order_id).filter(Boolean).join(", ");
          return lang==="th"
            ? `มีรายการขายค้าง ${numbers} กรุณาตรวจสอบการชำระเงินหรือยกเลิกบิลโดยผู้มีสิทธิ์ก่อนปิดกะ`
            : `Pending sales ${numbers}. Verify payment or explicitly cancel with authorization before closing.`;
        }
        return formatOpenBillBlockers(unknownError.blockers, lang) ?? localizeShiftError(unknownError.message, lang);
      }
      const message = unknownError instanceof Error ? unknownError.message : copy.unknownError;
      return localizeShiftError(message, lang);
    },
    [copy.requestTimeout, copy.unknownError, lang]
  );

  const loadState = useCallback(async () => {
    if (loadStateInFlightRef.current) return;
    loadStateInFlightRef.current = true;
    try {
      const { response, body } = await fetchJsonWithTimeout("/api/pos/session/current?view=shift_guard", { cache: "no-store" }, 12000);
      const sessionBody = body as SessionResponse | null;
      if (!response.ok || !sessionBody?.data) {
        setShift(null);
        setPhase("on_time");
        return;
      }
      applySessionState(sessionBody.data);
    } catch {
      if (phase !== "on_time") setError(copy.requestTimeout);
    } finally {
      loadStateInFlightRef.current = false;
      setLoading(false);
    }
  }, [applySessionState, copy.requestTimeout, phase]);

  useEffect(() => {
    const onSessionUpdated = (event: Event) => {
      applySessionState((event as CustomEvent<SessionResponse["data"]>).detail);
    };
    window.addEventListener(POS_SESSION_EVENT_NAME, onSessionUpdated);
    if (!busy) void loadState();
    const timer = window.setInterval(() => {
      if (!busy) void loadState();
    }, 60_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(POS_SESSION_EVENT_NAME, onSessionUpdated);
    };
  }, [applySessionState, busy, loadState]);

  const logoutToBranchSelection = useCallback(async () => {
    const { response, body } = await fetchJsonWithTimeout(
      "/api/auth/session/logout",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "switch_branch" })
      },
      15000
    );
    const logoutBody = body as { data?: { redirect_to?: string } | null; error?: { message?: string } | null } | null;
    if (!response.ok) {
      throw new Error(logoutBody?.error?.message ?? copy.unknownError);
    }
    window.location.assign(logoutBody?.data?.redirect_to ?? "/login/branches?flow=multi");
  }, [copy.unknownError]);

  const logoutFully = useCallback(async () => {
    if (logoutBusy) return;
    setLogoutBusy(true);
    setError(null);
    try {
      const { response, body } = await fetchJsonWithTimeout(
        "/api/auth/session/logout",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "full" })
        },
        15000
      );
      const logoutBody = body as { data?: { redirect_to?: string } | null; error?: { message?: string } | null } | null;
      if (!response.ok) {
        throw new Error(logoutBody?.error?.message ?? copy.unknownError);
      }
      window.location.assign(logoutBody?.data?.redirect_to ?? "/login/store");
    } catch (logoutError) {
      setError(toErrorMessage(logoutError));
      setLogoutBusy(false);
    }
  }, [copy.unknownError, logoutBusy, toErrorMessage]);

  const closeShift = useCallback(
    async (closingCashValue: number | null, approvalPin = "", clearOpenBills = true) => {
      if (!shift) return;
      window.dispatchEvent(new Event("cpi-windows-fast-print-prime"));
      const { response, body } = await fetchJsonWithTimeout(
        "/api/pos/shifts/close",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...opticalPrintRuntimeHeaders() },
          body: JSON.stringify({
            closing_cash: closingCashValue ?? undefined,
            quick_close: true,
            clear_open_bills: clearOpenBills,
            manager_pin: approvalPin.trim() || undefined
          })
        },
        SHIFT_MUTATION_TIMEOUT_MS
      );
      if (!response.ok) {
        throw new ShiftGuardApiError(body?.error?.code, body?.error?.message ?? copy.unknownError, body?.error?.blockers);
      }
      if ((body?.data as {rw_shift_print_status?:string}|null)?.rw_shift_print_status==="queued") { window.dispatchEvent(new Event("cpi-windows-print-agent-wake")); wakeNativePrintAgent(); }
    },
    [copy.unknownError, shift]
  );

  const openNextShift = useCallback(async () => {
    window.dispatchEvent(new Event("cpi-windows-fast-print-prime"));
    const { response, body } = await fetchJsonWithTimeout(
      "/api/pos/shifts/open",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...opticalPrintRuntimeHeaders() },
        body: JSON.stringify({ opening_cash: 0 })
      },
      SHIFT_MUTATION_TIMEOUT_MS
    );
    if (!response.ok) {
      throw new ShiftGuardApiError(body?.error?.code, body?.error?.message ?? copy.unknownError);
    }
    if ((body?.data as {rw_shift_print_status?:string}|null)?.rw_shift_print_status==="queued") { window.dispatchEvent(new Event("cpi-windows-print-agent-wake")); wakeNativePrintAgent(); }
  }, [copy.unknownError]);

  const resetShiftBlocker = useCallback(() => {
    setShiftBlockerCode(null);
    setShiftBlockers([]);
    setDismissedBlockerShiftId(null);
  }, []);

  const rememberBlockerFromError = useCallback((unknownError: unknown) => {
    if (unknownError instanceof ShiftGuardApiError) {
      setShiftBlockerCode(unknownError.code);
      setShiftBlockers(unknownError.blockers);
      setDismissedBlockerShiftId(null);
      return;
    }
    setShiftBlockerCode(null);
    setShiftBlockers([]);
  }, []);
  const needsManagerApproval = false;

  function getApprovalPinOrFail() {
    if (!needsManagerApproval) return "";
    const pin = managerPin.trim();
    if (pin.length >= 4) return pin;
    setError(copy.managerApprovalRequired);
    return null;
  }

  async function handleContinueToNextShift() {
    if (!shift || busy || opticalPolicy?.enabled) return;
    const approvalPin = getApprovalPinOrFail();
    if (approvalPin === null) return;
    setBusy("continue");
    setError(null);
    resetShiftBlocker();
    try {
      await closeShift(null, approvalPin);
      await openNextShift();
      setManagerPin("");
      await loadState();
    } catch (continueError) {
      rememberBlockerFromError(continueError);
      setError(toErrorMessage(continueError));
      await loadState();
    } finally {
      setBusy(null);
    }
  }

  async function handleClearOpenBillsAndContinue() {
    if (!shift || busy || opticalPolicy?.enabled) return;
    const approvalPin = getApprovalPinOrFail();
    if (approvalPin === null) return;
    const shouldCloseOnly = (phase === "urgent" || phase === "auto_close") && !needsManagerApproval;
    setBusy("clear_continue");
    setError(null);
    resetShiftBlocker();
    try {
      await closeShift(null, approvalPin);
      if (shouldCloseOnly) {
        setManagerPin("");
        await loadState();
        return;
      }
      await openNextShift();
      setManagerPin("");
      await loadState();
    } catch (clearError) {
      rememberBlockerFromError(clearError);
      setError(toErrorMessage(clearError));
      await loadState();
    } finally {
      setBusy(null);
    }
  }

  async function handleManualClose() {
    if (!shift || busy) return;
    if(opticalPolicy?.enabled && !closingCash.trim()){
      setError(lang==="th"?"กรุณานับและกรอกเงินสดปลายกะก่อนยืนยัน":"Count and enter the closing cash before confirming.");
      return;
    }
    const parsed = Number(closingCash.trim() || "0");
    if (!Number.isFinite(parsed) || parsed < 0) {
      setError(copy.invalidClosingCash);
      return;
    }
    const approvalPin = getApprovalPinOrFail();
    if (approvalPin === null) return;
    setBusy("close");
    setError(null);
    resetShiftBlocker();
    try {
      await closeShift(parsed, approvalPin, !opticalPolicyRef.current?.enabled);
      setManagerPin("");
      await logoutToBranchSelection();
    } catch (closeError) {
      rememberBlockerFromError(closeError);
      setError(toErrorMessage(closeError));
      if (opticalPolicyRef.current?.enabled) {
        // An explicit rejection must immediately release the confirmation UI.
        // For uncertain network outcomes, refresh the authoritative shift state.
        setBusy(null);
        if (!(closeError instanceof ShiftGuardApiError)) void loadState();
      } else {
        await loadState();
        setBusy(null);
      }
    }
  }

  useEffect(() => {
    if (!shift || !cycle) return;
    if (phase !== "auto_close") return;
    // Optical CUSTOM is closed by pg_cron even if this screen is closed.
    // Never send the restaurant cash-less close API from the browser.
    if(opticalPolicy?.enabled)return;
    if (needsManagerApproval) return;
    if (autoCloseRunRef.current === shift.id) return;
    autoCloseRunRef.current = shift.id;
    setBusy("autoclose");
    setError(null);
    resetShiftBlocker();
    void closeShift(null, "", true)
      .then(async () => {
        await loadState();
        setBusy(null);
      })
      .catch((closeError) => {
        rememberBlockerFromError(closeError);
        setError(toErrorMessage(closeError));
        setBusy(null);
      });
  }, [closeShift, cycle, loadState, needsManagerApproval, phase, opticalPolicy, rememberBlockerFromError, resetShiftBlocker, shift, toErrorMessage]);
  // Read-only, bounded check only for the expired Optical shift. No extra
  // request or idle polling for any other sales mode.
  const opticalPendingShiftId=opticalPolicy?.enabled && phase!=="on_time" ? shift?.id : undefined;
  useEffect(()=>{
    if(!opticalPendingShiftId || dismissedBlockerShiftId===opticalPendingShiftId)return;
    let cancelled=false;
    setOpticalPending(null);
    setOpticalPendingFailed(false);
    void fetchJsonWithTimeout("/api/pos/optical/shift-close-blockers",{cache:"no-store"},10000)
      .then(({response,body})=>{
        if(cancelled)return;
        const result=body?.data as {shift_id?:string;count?:number;blockers?:ShiftOpenBillBlocker[]}|null;
        if(!response.ok||result?.shift_id!==opticalPendingShiftId||
          typeof result.count!=="number"||!Number.isInteger(result.count)||result.count<0||
          !Array.isArray(result.blockers)||(result.count>0&&result.blockers.length===0)){
          setOpticalPendingFailed(true);return;
        }
        setOpticalPending({shiftId:opticalPendingShiftId,count:result.count,blockers:result.blockers});
        // Refresh stale close-response blockers after the cashier resolves them.
        setShiftBlockerCode(previous=>previous==="shift_has_open_bills"?null:previous);
        setShiftBlockers([]);
        if(result.count===0)setError(null);
      }).catch(()=>{if(!cancelled)setOpticalPendingFailed(true);});
    return ()=>{cancelled=true;};
  },[opticalPendingShiftId,dismissedBlockerShiftId,opticalPendingRefresh]);

  function handleManageOpenBill() {
    if (!shift || busy) return;
    setShowCloseModal(false);
    setError(null);
    setDismissedBlockerShiftId(shift.id);
    // An Optical bill must be paid or explicitly cancelled by an authorized
    // operator. Never auto-void it from shift close or modify any payment.
    if (opticalPolicy?.enabled) {
      const orderId = (shiftBlockers.length ? shiftBlockers : opticalPending?.blockers ?? [])
        .find((item) => item.order_id)?.order_id;
      const recoveryUrl = shiftBillRecoveryHref(shift.id, orderId);
      if (recoveryUrl) {
        try {
          const grace = newShiftBillRecoveryGrace(shift.id);
          if (grace) window.sessionStorage.setItem(SHIFT_BILL_RECOVERY_STORAGE_KEY, JSON.stringify(grace));
        } catch {
          // Client storage is optional; navigation still proceeds.
        }
        router.push(recoveryUrl);
      }
    }
  }

  const reconciliation=useOpticalShiftReconciliation(shift?.id,opticalPolicy?.enabled===true&&showCloseModal);
  const opticalSnapshot=reconciliation.snapshot;
  const expectedVerified=!opticalPolicy?.enabled||opticalSnapshot?.expected_cash!=null;
  if (loading || !shift || !cycle || phase === "on_time") return null;

  const opticalManualCloseRequired=opticalPolicy?.enabled===true && !opticalPolicy.automaticClosureReady;
  const forceClose = (phase === "urgent" || phase === "auto_close") && !needsManagerApproval;
  const verifiedOpticalPending=opticalPolicy?.enabled && opticalPending?.shiftId===shift.id ? opticalPending:null;
  const hasOpenBillBlockers = shiftBlockerCode === "shift_has_open_bills" && shiftBlockers.length > 0;
  const visibleBlockers=hasOpenBillBlockers ? shiftBlockers : verifiedOpticalPending?.blockers??[];
  const hasPendingCloseBlockers=hasOpenBillBlockers || (opticalPolicy?.enabled===true && visibleBlockers.length>0);
  if (dismissedBlockerShiftId === shift.id && hasPendingCloseBlockers) return null;

  const openBillTarget = formatOpenBillTarget(visibleBlockers[0]);
  const progressText =
    busy === "continue"
        ? copy.continuingProgress
      : busy === "clear_continue"
        ? forceClose
          ? copy.clearOpenBillsCloseProgress
          : copy.clearOpenBillsProgress
        : busy
          ? copy.closingProgress
          : null;
  const canClearOpenBills = !hasOpenBillBlockers && (shiftBlockerCode === "shift_has_open_bills" || forceClose);
  const allowClearOpenBills = canClearOpenBills && !opticalPolicy?.enabled;
  const hasClosingCashInput = closingCash.trim().length > 0;
  const closingCashAmount = Number(closingCash.trim() || "0");
  const closingCashIsValid = Number.isFinite(closingCashAmount) && closingCashAmount >= 0;
  const expectedCash = opticalPolicy?.enabled?(opticalSnapshot?.expected_cash??0):shift.metrics.cash_total;
  const cashVariance = closingCashIsValid ? Number((closingCashAmount - expectedCash).toFixed(2)) : 0;
  const cashStatusClass =
    !hasClosingCashInput
      ? "border-slate-200 bg-white text-slate-600"
      : !closingCashIsValid || Math.abs(cashVariance) < 0.01
      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
      : cashVariance < 0
        ? "border-rose-200 bg-rose-50 text-rose-700"
        : "border-amber-200 bg-amber-50 text-amber-700";
  const cashStatusText =
    !hasClosingCashInput
      ? copy.waitingCashInput
      : !closingCashIsValid || Math.abs(cashVariance) < 0.01
      ? copy.balanced
      : `${cashVariance < 0 ? copy.short : copy.over} ${formatMoney(Math.abs(cashVariance), lang)}`;
  const visualViewportStyle: CSSProperties = visualViewportFrame
    ? {
        left: visualViewportFrame.left,
        top: visualViewportFrame.top,
        width: visualViewportFrame.width,
        height: visualViewportFrame.height
      }
    : { inset: 0 };

  return (
    <>
      <div
        className="fixed z-[95] grid place-items-center overflow-y-auto bg-slate-950/45 p-4 backdrop-blur-[2px]"
        style={visualViewportStyle}
      >
      <section className="relative z-[100] max-h-full w-[min(560px,100%)] overflow-y-auto rounded-3xl border border-slate-200 bg-white p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-xl font-black text-slate-900">{copy.title}</h3>
            <p className="mt-1 text-sm text-slate-600">{copy.subtitle}</p>
          </div>
          <span className="rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-bold text-blue-700">
            {slotLabel(cycle.slot, lang)} - {slotWindowLabel(cycle.slot, lang)}
          </span>
        </div>

        <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
          <p>
            {copy.opened}: <strong>{formatDateTime(shift.opened_at, lang)}</strong>
          </p>
          <p>
            {copy.windowEnded}: <strong>{formatDateTime(cycle.endAt.toISOString(), lang)}</strong>
          </p>
          {phase === "urgent" ? <p className="mt-1 font-bold text-amber-700">{copy.urgentHint}</p> : null}
          {phase === "auto_close" ? <p className="mt-1 font-bold text-rose-700">
            {opticalManualCloseRequired
              ? (lang==="th"?"ครบวันทำการแล้ว · โปรดนับเงินสดและปิดกะรายวัน (ตัวจัดตารางงานเซิร์ฟเวอร์ยังไม่เปิดใช้งาน)":"Business day ended · Count cash and close the daily shift; server job is pending.")
              : opticalPolicy?.enabled
                ? (lang==="th"?"ครบกำหนดปิดกะรายวันแล้ว · ต้องตรวจสอบรายการค้างก่อนปิดกะ":"Daily cutoff reached · Pending sales must be checked before closing.")
                : copy.autoClosing}
          </p> : null}
        </div>

        {opticalPolicy?.enabled ? (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950" role="status" aria-live="polite">
            {hasPendingCloseBlockers ? <>
              <p className="font-bold">{lang==="th"?"ยังปิดกะไม่ได้ — มีรายการขายค้าง":"Shift cannot close — pending sales"}</p>
              <p className="mt-1">{lang==="th"?"ตรวจสอบการชำระเงิน หรือยกเลิกบิลตามสิทธิ์ก่อนปิดกะ ห้ามสร้างรายการขายใหม่ระหว่างจัดการบิลค้าง":"Verify payment or cancel with permission before closing. Do not create new sales while resolving pending bills."}</p>
              <ul className="mt-2 space-y-1">
                {visibleBlockers.slice(0,5).map((bill,index)=><li key={bill.order_id??index} className="flex justify-between gap-2">
                  <span>{bill.order_no??bill.order_id??"-"} · {bill.status??"-"}</span>
                  <strong>{bill.total==null?"-":formatMoney(Number(bill.total),lang)} {opticalPolicy.country==="LA"?"LAK":""}</strong>
                </li>)}
              </ul>
              {verifiedOpticalPending && verifiedOpticalPending.count>5 ? <p>{lang==="th"?"จำนวนบิลค้างทั้งหมด":"Total pending bills"}: {verifiedOpticalPending.count}</p>:null}
            </>: opticalPendingFailed ?
              <p>{lang==="th"?"ยังตรวจสอบรายการค้างไม่ได้ กรุณาตรวจสอบอีกครั้ง":"Unable to verify pending sales. Please retry."}</p>:
              verifiedOpticalPending ?
                <p>{lang==="th"?"ไม่พบบิลค้างจากการตรวจสอบล่าสุด ระบบจะตรวจสอบยอดอีกครั้งเมื่อยืนยันปิดกะ":"No pending bills found in the latest check. Closing will revalidate the ledger."}</p>:
                <p>{lang==="th"?"กำลังตรวจสอบรายการขายค้าง...":"Checking pending sales..."}</p>}
            <button type="button" disabled={Boolean(busy)||logoutBusy} onClick={()=>setOpticalPendingRefresh(v=>v+1)}
              className="mt-2 rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold">
              {lang==="th"?"ตรวจสอบอีกครั้ง":"Check again"}
            </button>
          </div>
        ):null}

        {needsManagerApproval ? (
          <label className="mt-3 grid gap-1 text-sm font-semibold text-slate-700">
            {copy.managerPinLabel}
            <input
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              value={managerPin}
              disabled={Boolean(busy)}
              onChange={(event) => {
                setManagerPin(event.target.value);
                if (error) setError(null);
              }}
              className="h-11 rounded-xl border border-amber-200 bg-amber-50/60 px-3 text-sm font-semibold outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100 disabled:bg-slate-100 disabled:text-slate-500"
              placeholder={copy.managerPinPlaceholder}
            />
            <span className="text-xs font-semibold text-amber-700">{copy.managerApprovalRequired}</span>
          </label>
        ) : null}

        {progressText ? (
          <div className="mt-3 flex items-center gap-3 rounded-xl border border-blue-100 bg-blue-50 px-3 py-3 text-sm font-semibold text-blue-800">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-blue-200 border-t-blue-700" aria-hidden />
            <span>{progressText}</span>
          </div>
        ) : null}

        {error ? (
          <div className="absolute left-1/2 top-4 z-[130] w-[min(480px,100%)] -translate-x-1/2 rounded-2xl border border-rose-200 bg-white px-4 py-3 text-sm font-semibold text-rose-700 shadow-2xl shift-close-toast" role="status" aria-live="polite">
            <strong className="block text-rose-800">แจ้งเตือน</strong>
            <span className="mt-1 block">{error}</span>
          </div>
        ) : null}
        <p className="mt-4 text-xs text-slate-500">{copy.logoutHint}</p>

        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => void logoutFully()}
            disabled={Boolean(busy) || logoutBusy}
            className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {logoutBusy ? copy.closingProgress : copy.logoutLabel}
          </button>
          {!forceClose && !opticalPolicy?.enabled ? (
            <button
              type="button"
              onClick={() => void handleContinueToNextShift()}
              disabled={Boolean(busy)}
              className="h-10 rounded-xl border border-blue-200 bg-blue-50 px-4 text-sm font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-60"
            >
              {busy === "continue" ? copy.continuingProgress : copy.continueLabel}
            </button>
          ) : null}
          {hasPendingCloseBlockers ? (
            <button
              type="button"
              onClick={() => handleManageOpenBill()}
              disabled={Boolean(busy)}
              className="min-h-10 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-bold text-amber-800 hover:bg-amber-100 disabled:opacity-60"
            >
              {opticalPolicy?.enabled ? (lang==="th"?"กลับไปจัดการบิลค้าง (5 นาที)":"Resolve pending bills (5 min)") : openBillTarget ? `${copy.manageOpenBillLabel} ${openBillTarget}` : copy.manageOpenBillLabel}
            </button>
          ) : null}
          {allowClearOpenBills ? (
            <button
              type="button"
              onClick={() => void handleClearOpenBillsAndContinue()}
              disabled={Boolean(busy)}
              className="h-10 rounded-xl border border-amber-300 bg-amber-50 px-4 text-sm font-bold text-amber-800 hover:bg-amber-100 disabled:opacity-60"
            >
              {busy === "clear_continue"
                ? forceClose
                  ? copy.clearOpenBillsCloseProgress
                  : copy.clearOpenBillsProgress
                : forceClose
                  ? copy.clearOpenBillsCloseLabel
                  : copy.clearOpenBillsLabel}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setShowCloseModal(true)}
            disabled={Boolean(busy) || (opticalPolicy?.enabled===true && (hasPendingCloseBlockers || (!verifiedOpticalPending && !opticalPendingFailed)))}
            className="h-10 rounded-xl bg-slate-900 px-4 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {busy && busy !== "continue" ? copy.closingProgress : copy.closeLabel}
          </button>
        </div>
      </section>
      </div>

      {showCloseModal ? (
        <div
          className="fixed z-[105] grid place-items-center overflow-y-auto bg-slate-950/30 p-4"
          style={visualViewportStyle}
        >
          <section className="relative z-[110] max-h-full w-[min(460px,100%)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
          <h4 className="text-lg font-black text-slate-900">{busy === "close" ? copy.closingProgress : copy.closeNowTitle}</h4>
          <p className="mt-1 text-sm text-slate-600">{copy.closeNowDesc}</p>
          {opticalPolicy?.enabled && error && !busy ? (
            <div role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">
              <p>{error}</p>
              {hasPendingCloseBlockers ? (
                <button type="button" onClick={handleManageOpenBill} className="mt-2 rounded-lg border border-amber-300 bg-white px-3 py-2 text-amber-800">
                  {openBillTarget ? `${copy.manageOpenBillLabel} ${openBillTarget}` : copy.manageOpenBillLabel}
                </button>
              ) : null}
            </div>
          ) : null}
          {busy === "close" ? (
            <div className="mt-3 flex items-center gap-3 rounded-xl border border-blue-100 bg-blue-50 px-3 py-3 text-sm font-semibold text-blue-800">
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-blue-200 border-t-blue-700" aria-hidden />
              <span>{copy.closingProgress}</span>
            </div>
          ) : null}
          {needsManagerApproval ? (
            <label className="mt-3 grid gap-1 text-sm font-semibold text-slate-700">
              {copy.managerPinLabel}
              <input
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                value={managerPin}
                disabled={Boolean(busy)}
                onChange={(event) => {
                  setManagerPin(event.target.value);
                  if (error) setError(null);
                }}
                className="h-11 rounded-xl border border-amber-200 bg-amber-50/60 px-3 text-sm font-semibold outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100 disabled:bg-slate-100 disabled:text-slate-500"
                placeholder={copy.managerPinPlaceholder}
              />
              <span className="text-xs font-semibold text-amber-700">{copy.managerApprovalRequired}</span>
            </label>
          ) : null}
          <label className="mt-3 grid gap-1 text-sm font-semibold text-slate-700">
            {copy.closingCash}
            <input
              type="number"
              step="0.01"
              min={0}
              value={closingCash}
              disabled={Boolean(busy)}
              onChange={(event) => {
                setClosingCash(event.target.value);
                if (error) setError(null);
              }}
              className="h-11 rounded-xl border border-slate-300 px-3 disabled:bg-slate-100 disabled:text-slate-500"
              placeholder="0.00"
            />
          </label>
          <div className="mt-3 grid gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold text-slate-600">{copy.cashSales}</span>
              <strong className="text-slate-950">{expectedVerified?formatMoney(expectedCash, lang):"—"}</strong>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold text-slate-600">{copy.transferSales}</span>
              <strong className="text-slate-950">{formatMoney(shift.metrics.transfer_total, lang)}</strong>
            </div>
            <div className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 ${cashStatusClass}`}>
              <span className="font-bold">{copy.cashStatus}</span>
              <strong>{expectedVerified?cashStatusText:"—"}</strong>
            </div>
          </div>
          {opticalPolicy?.enabled?<div className="mt-2 text-sm">{!expectedVerified?<p role="status">{lang==="th"?"ตรวจสอบยอดหรือบิลค้างกับผู้จัดการร้านก่อนปิดกะ":"Verify shift totals or pending bills with the store manager."}</p>:null}<button type="button" className="min-h-10 rounded-lg border bg-white px-3" onClick={reconciliation.refresh}>{lang==="th"?"ตรวจสอบยอดใหม่":"Refresh totals"}</button></div>:null}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              disabled={Boolean(busy) || logoutBusy || opticalPolicy?.enabled===true}
              className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {copy.print}
            </button>
            <button
              type="button"
              onClick={() => setShowCloseModal(false)}
              disabled={Boolean(busy) || logoutBusy}
              className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {copy.cancel}
            </button>
            <button
              type="button"
              onClick={() => void logoutFully()}
              disabled={Boolean(busy) || logoutBusy}
              className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {logoutBusy ? copy.closingProgress : copy.logoutLabel}
            </button>
            <button
              type="button"
              onClick={() => void handleManualClose()}
              disabled={Boolean(busy) || logoutBusy || !expectedVerified}
              className="h-10 rounded-xl bg-slate-900 px-4 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {busy === "close" ? copy.closingProgress : copy.confirmClose}
            </button>
          </div>
          </section>
        </div>
      ) : null}
      <style jsx>{`
        .shift-close-toast {
          animation: shiftCloseToastIn 180ms ease-out;
        }

        @keyframes shiftCloseToastIn {
          from {
            opacity: 0;
            transform: translate(-50%, -10px) scale(0.98);
          }
          to {
            opacity: 1;
            transform: translate(-50%, 0) scale(1);
          }
        }
      `}</style>
    </>
  );
}