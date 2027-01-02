"use client";

import { useEffect, useMemo, useState } from "react";
import { PosCustomerDisplayV2Screen, type CustomerDisplayV2ScreenState } from "@/components/pos/pos-customer-display-v2-screen";
import { isCustomerDisplayPayloadFresh, subscribeCustomerDisplayUpdates, RECYCLING_DISPLAY_LEASE_MS, CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS, expireCustomerDisplayPaidState, type CustomerDisplayV2Payload } from "@/lib/customer-display-v2";
import { CustomerDisplayOrientationFrame } from "@/components/pos/customer-display-orientation-frame";
import { parseCustomerDisplayOrientation,type CustomerDisplayOrientation } from "@/lib/customer-display-orientation";
import type { Language } from "@/lib/i18n";
import {acceptCustomerDisplaySnapshot} from "@/lib/customer-display-sync";
import { createNativeDisplayResponseReader } from "@/lib/customer-display-native-revalidation";
import { shouldDisableNativeCustomerDisplayForDiagnostics, type NativeDisplayDiagnostics } from "@/lib/android-pos/native-device-policy";

type NativeStateResponse = {
  data?: {
    orientation?:unknown;
    channel?: string;
    data?: {
      payload?: CustomerDisplayV2Payload | Record<string, unknown>;
      updated_at?: string;
    } | null;
  } | null;
};

type CpiposMdmBridge = {
  diagnosticsJson?: () => string;
};

declare global {
  interface Window {
    CpiposMdm?: CpiposMdmBridge;
  }
}

const NATIVE_STATE_CLIENT_TIMEOUT_MS = 4_000;
const HEALTHY_POLL_MS = 1_000;
const DEVICE_STATE_BACKOFF_MS = 10_000;
const AUTH_BACKOFF_MS = 30_000;
const MAX_TRANSIENT_BACKOFF_MS = 30_000;

function shouldDisableNativeCustomerDisplay() {
  try {
    const raw = window.CpiposMdm?.diagnosticsJson?.();
    if (!raw) return false;
    const diagnostics = JSON.parse(raw) as NativeDisplayDiagnostics;
    return shouldDisableNativeCustomerDisplayForDiagnostics(diagnostics);
  } catch {
    return false;
  }
}

function emptyIdleState(): CustomerDisplayV2ScreenState {
  return {
    phase: "idle",
    store_name: "CpIPOS",
    store_logo_url: null,
    branch_name: null,
    device_name: null,
    order_no: null,
    items: [],
    subtotal_amount: 0,
    discount_amount: 0,
    total_amount: 0,
    cash_received: null,
    change_amount: null,
    payment_qr_url: null,
    media_urls: []
  };
}

function toScreenState(payload: CustomerDisplayV2Payload): CustomerDisplayV2ScreenState {
  const items = Array.isArray(payload.items) ? payload.items : [];
  const forcedIdle = payload.phase === "cart" && items.length === 0;

  return {
    phase: forcedIdle ? "idle" : payload.phase,
    transaction_kind: payload.transaction_kind,
    tax_amount: payload.tax_amount,
    store_name: payload.store_name || "CpIPOS",
    store_logo_url: payload.store_logo_url,
    branch_name: payload.branch_name,
    device_name: payload.device_name,
    order_no: payload.order_no,
    items,
    subtotal_amount: Number(payload.subtotal_amount ?? 0),
    discount_amount: Number(payload.discount_amount ?? 0),
    total_amount: Number(payload.total_amount ?? 0),
    cash_received: payload.cash_received,
    change_amount: payload.change_amount,
    payment_qr_url: payload.payment_qr_url,
    payment_method: payload.payment_method,
    media_urls: Array.isArray(payload.media_urls) ? payload.media_urls : []
  };
}

export function PosCustomerDisplayV2Native({ lang }: { lang: Language }) {
  const [orientation,setOrientation]=useState<CustomerDisplayOrientation>("auto");
  const [payload, setPayload] = useState<CustomerDisplayV2Payload | null>(null);
  const [disabledForNativeDevice, setDisabledForNativeDevice] = useState(false);

  useEffect(() => {
    if (shouldDisableNativeCustomerDisplay()) {
      setDisabledForNativeDevice(true);
      setPayload(null);
      return;
    }

    let disposed = false;
    let inFlight = false;
    let refreshRequested = false;
    let timerId: number | null = null;
    let transientBackoffMs = HEALTHY_POLL_MS;
    let channel: string | undefined;
    let wakePending = false;
    let activeController: AbortController | null = null;
    let lastConfirmedAt = 0;
    let clearTimer: number | null = null;
    const responseReader = createNativeDisplayResponseReader<NativeStateResponse>();
    const clearOnFailure = () => {
      responseReader.reset();
      if (disposed) return;
      const remaining = Math.max(0, 5_000 - (Date.now() - lastConfirmedAt));
      setPayload(previous => previous?.phase === 'cart' && remaining > 0 ? previous : null);
      if (clearTimer === null && remaining > 0) clearTimer = window.setTimeout(() => {
        clearTimer = null;
        if (!disposed) setPayload(null);
      }, remaining);
    };
    const clearFailureTimer = () => { if (clearTimer !== null) window.clearTimeout(clearTimer); clearTimer = null; };

    const schedule = (delayMs: number) => {
      if (disposed) return;
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => void sync(), Math.max(0, delayMs));
    };

    const sync = async () => {
      if (disposed) return;
      if (inFlight) { wakePending = true; return; }
      if (document.visibilityState !== "visible") {
        schedule(DEVICE_STATE_BACKOFF_MS);
        return;
      }

      inFlight = true;
      let nextDelayMs = HEALTHY_POLL_MS;
      const controller = new AbortController();
      activeController = controller;
      const timeoutId = window.setTimeout(() => controller.abort(), NATIVE_STATE_CLIENT_TIMEOUT_MS);
      const forceRefresh=refreshRequested;refreshRequested=false;
      const conditionalRequest = responseReader.request(forceRefresh);
      try {
        const response = await fetch("/api/pos/customer-display/v2/native-state", {
          cache: "no-store",
          credentials: "same-origin",
          headers: conditionalRequest.headers,
          signal: controller.signal
        });

        if (response.status === 401 || response.status === 403) {
          responseReader.reset();
          if (!disposed) setPayload(null);
          transientBackoffMs = HEALTHY_POLL_MS;
          nextDelayMs = AUTH_BACKOFF_MS;
          return;
        }
        if (response.status === 409) {
          responseReader.reset();
          if (!disposed) setPayload(null);
          transientBackoffMs = HEALTHY_POLL_MS;
          nextDelayMs = DEVICE_STATE_BACKOFF_MS;
          return;
        }
        if (!response.ok) {
          clearOnFailure();
          transientBackoffMs = Math.min(MAX_TRANSIENT_BACKOFF_MS, Math.max(2_000, transientBackoffMs * 2));
          nextDelayMs = transientBackoffMs;
          return;
        }

        if (response.headers.get('x-pos-customer-display-cache') === 'stale') { clearOnFailure(); return; }
        const body = await responseReader.read(response, conditionalRequest.sentTag);
        if (disposed) { responseReader.reset(); return; }
        channel = body.data?.channel;
        clearFailureTimer();
        lastConfirmedAt = Date.now();
        if(!disposed)setOrientation(parseCustomerDisplayOrientation(body.data?.orientation));
        const next = body.data?.data?.payload as CustomerDisplayV2Payload | undefined;
        transientBackoffMs = HEALTHY_POLL_MS;
        if (!next || next.version !== 2 || !isCustomerDisplayPayloadFresh(next)) {
          if (!disposed) setPayload(null);
          return;
        }
        const visible = expireCustomerDisplayPaidState(next);
        if (!disposed) setPayload(previous => acceptCustomerDisplaySnapshot(previous,visible));
      } catch {
        clearOnFailure();
        transientBackoffMs = Math.min(MAX_TRANSIENT_BACKOFF_MS, Math.max(2_000, transientBackoffMs * 2));
        nextDelayMs = transientBackoffMs;
      } finally {
        window.clearTimeout(timeoutId);
        activeController = null;
        inFlight = false;
        const immediate = wakePending && nextDelayMs === HEALTHY_POLL_MS;
        wakePending = false;
        schedule(immediate ? 0 : nextDelayMs);
      }
    };

    const resumeImmediately = () => {
      if (disposed || document.visibilityState !== "visible") return;
      transientBackoffMs = HEALTHY_POLL_MS;
      if (inFlight) wakePending = true;
      else schedule(0);
    };

    const unsubscribe = subscribeCustomerDisplayUpdates(updatedChannel => {
      if (channel && updatedChannel === channel) {refreshRequested=true;resumeImmediately();}
    });
    schedule(0);
    document.addEventListener("visibilitychange", resumeImmediately);
    window.addEventListener("focus", resumeImmediately);
    window.addEventListener("online", resumeImmediately);
    return () => {
      disposed = true;
      unsubscribe();
      responseReader.reset();
      clearFailureTimer();
      activeController?.abort();
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener("visibilitychange", resumeImmediately);
      window.removeEventListener("focus", resumeImmediately);
      window.removeEventListener("online", resumeImmediately);
    };
  }, []);

  // Never hold the previous paid bill while the cashier is ready for the next.
  // Keep the existing store identity when locally reverting to idle.
  useEffect(() => {
    if (!payload || (payload.phase !== "paid" && !payload.transaction_kind)) return;
    const duration = payload.phase === "paid" ? CUSTOMER_DISPLAY_V2_PAID_VISIBLE_MS : RECYCLING_DISPLAY_LEASE_MS;
    const remaining = Math.max(0, Date.parse(payload.updated_at) + duration - Date.now() + 1);
    const timer = window.setTimeout(() => setPayload(previous =>
      previous === payload ? (payload.phase === "paid" ? expireCustomerDisplayPaidState(payload) : null) : previous), remaining);
    return () => window.clearTimeout(timer);
  }, [payload]);
  const screenState = useMemo(() => (payload && isCustomerDisplayPayloadFresh(payload) ? toScreenState(payload) : emptyIdleState()), [payload]);
  const hideCashRowsForTransferPaid = payload?.phase === "paid" && payload.payment_method === "bank_transfer";

  if (disabledForNativeDevice) {
    return <div data-cdv2-native="1" data-cdv2-disabled="native-single-display" style={{ width: "100vw", height: "100dvh", background: "#ffffff" }} />;
  }

  return (
    <div
      data-cdv2-native="1"
      data-cdv2-transfer-paid={hideCashRowsForTransferPaid ? "1" : "0"}
      style={{ width: "100vw", height: "100dvh", minHeight: "100vh", overflow: "hidden", overscrollBehavior: "none" }}
    >
      <style>{`[data-cdv2-native="1"] .cdv2-screen {width:100%;height:100%;min-height:0;overflow:hidden;overscroll-behavior:none;}`}</style>
      {hideCashRowsForTransferPaid ? (
        <style>{`[data-cdv2-transfer-paid="1"] .cdv2-cash-detail { display: none; }`}</style>
      ) : null}
      <CustomerDisplayOrientationFrame orientation={orientation}><PosCustomerDisplayV2Screen lang={lang} state={screenState} /></CustomerDisplayOrientationFrame>
    </div>
  );
}
