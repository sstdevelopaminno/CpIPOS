"use client";

import { resolvePos118SalesReentry } from "@/lib/pos/pos118-sales-reentry";
import { settlePos118OptionalStartup } from "@/lib/pos/pos118-startup-budget";
import { useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import {
  buildPosSalesModeOrderStorageKey,
  getPreferredPosSalesMode,
  getAuthorizedCustomPosStartupMode,
  normalizePosSalesModeOrder,
  parsePosScopeIdentity,
  shouldForcePreferredPosSalesMode,
  type PosSalesMode,
  type PosScopeIdentity,
  type PosStartupSalesMode
} from "@/lib/pos-sales-mode-preferences";
import { fetchCurrentProductProfile, readCachedProductProfile } from "@/lib/pos-product-profile-client";
import { POS_MODE_FEATURES } from "@/lib/pos-feature-map";
import { isAuthorizedOpticalRetailMode, normalizeCustomPosSalesModes } from "@/lib/pos-sales-modes";

const POS_SCOPE_KEY = "pos_scope_v001";
const SALES_MODE_ORDER_API = "/api/pos/settings/sales-mode-order";
const FEATURES_API = "/api/pos/features?refresh=1";
const WAIT_STEP_MS = 100;
const SCOPE_WAIT_LIMIT = 50;
const ACTIVATION_TIMEOUT_MS = 30000;
const FEATURE_RETRY_DELAYS_MS = [250, 650] as const;

type PosFeaturesSnapshot = {
  data?: {
    tenant_id?: string;
    branch_id?: string;
    is_custom?: boolean;
    is_internal_test_full?: boolean;
    sales_modes?: unknown;
    retail_wholesale?: boolean;
    features?: Record<string, boolean>;
  } | null;
};

function readScope() {
  try {
    return parsePosScopeIdentity(window.localStorage.getItem(POS_SCOPE_KEY));
  } catch {
    return null;
  }
}

function wait(ms: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

/** Retry only transient feature-service failures; a 401/403 is authoritative.
 * Never use localStorage grants or a disabled legacy selling mode as fallback.
 */
async function boundedStartupFetch(url:string,init:RequestInit,timeoutMs=8000){
  const controller=new AbortController();
  const timer=window.setTimeout(()=>controller.abort(),timeoutMs);
  try{return await fetch(url,{...init,signal:controller.signal});}finally{window.clearTimeout(timer);}
}

async function readFreshStartupFeatures(isCancelled: () => boolean): Promise<PosFeaturesSnapshot | null> {
  for (let attempt = 0; attempt <= FEATURE_RETRY_DELAYS_MS.length && !isCancelled(); attempt += 1) {
    try {
      const response = await boundedStartupFetch(FEATURES_API, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store"
      });
      if (response.ok) {
        const body = (await response.json().catch(() => null)) as PosFeaturesSnapshot | null;
        if (body?.data) return body;
      }
      if (response.status === 401 || response.status === 403 || (response.status >= 400 && response.status < 500 && response.status !== 429)) {
        return null;
      }
    } catch {
      // Temporary offline/transport failure; try again briefly.
    }
    if (attempt < FEATURE_RETRY_DELAYS_MS.length) await wait(FEATURE_RETRY_DELAYS_MS[attempt]);
  }
  return null;
}

function parseModeOrder(payload: unknown): PosSalesMode[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  return normalizePosSalesModeOrder((data as { order?: unknown }).order);
}

// Single-use, per-entry requests only. Do not cache grants or reuse across sessions.
export function beginPos118StartupReads(scope: PosScopeIdentity, isCancelled: () => boolean) {
  return {
    startedAt: performance.now(),
    profileTask: fetchCurrentProductProfile(scope.tenantId).catch(() => null),
    orderTask: boundedStartupFetch(SALES_MODE_ORDER_API, { method: "GET", credentials: "same-origin", cache: "no-store" })
      .then(async response => response.ok ? parseModeOrder(await response.json().catch(() => null)) : null).catch(() => null),
    featureTask: readFreshStartupFeatures(isCancelled).then(payload => ({ payload, completedAt: performance.now() }))
  };
}
export type Pos118StartupReads = ReturnType<typeof beginPos118StartupReads>;
const POS118_PREFETCH_MAX_AGE_MS = 5_000;
/**
 * The authenticated POS session/shift gate mounts this controller before the
 * dynamic React sales module. Server entitlements choose ONE initial mode.
 * Its child receives that mode as a React prop and acknowledges AFTER commit.
 * Neither authorization nor the initial selection depends on DOM selectors,
 * event timing, a mounted takeaway button or a separate scanner controller.
 */
export function PosInitialSalesModeController({
  initialScope,
  lang,
  SalesComponent,
  startupReads
}: {
  initialScope?: PosScopeIdentity | null;
  startupReads?: Pos118StartupReads | null;
  lang: "th" | "en" | "lo";
  SalesComponent: ComponentType<{lang?: "th" | "en" | "lo"; startupMode?: PosStartupSalesMode; retailWholesale?: boolean; pos118Reentry?: { tableId: string | null }; onStartupModeReady?: (mode: PosStartupSalesMode) => void; onStartupModeBlocked?: (mode: PosStartupSalesMode) => void}>;
}) {
  const [attempt, setAttempt] = useState(0);
  const [retailWholesale, setRetailWholesale] = useState(false);
  const [startupStatus, setStartupStatus] = useState<"pending" | "ready" | "error">("pending");
  const [startupFailureCode, setStartupFailureCode] = useState<string | null>(null);
  const [pos118Reentry, setPos118Reentry] = useState<{ tableId: string | null } | null>(null);
  const [authorizedMode, setAuthorizedMode] = useState<PosStartupSalesMode | null>(null);
  const activeModeRef = useRef<PosStartupSalesMode | null>(null);
  const launchedWithCustomPolicyRef = useRef(false);

  const onBlocked = useCallback((mode: PosStartupSalesMode) => {
    if (mode !== activeModeRef.current) return;
    setStartupFailureCode("POS-START-DRAFT");
    setStartupStatus("error");
  }, []);

  const onReady = useCallback((mode: PosStartupSalesMode) => {
    // Ignore a stale child from a prior Session/branch or retry.
    if (mode !== activeModeRef.current) return;
    setStartupFailureCode(null);
    setStartupStatus("ready");
  }, []);

  useEffect(() => {
    if (!authorizedMode || startupStatus !== "pending") return;
    const timer = window.setTimeout(() => {
      setStartupFailureCode("POS-START-REACT");
      setStartupStatus("error");
    }, ACTIVATION_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [authorizedMode, startupStatus]);

  useEffect(() => {
    let cancelled = false;
    activeModeRef.current = null;
    const fail = (failureCode: string) => {
      if (cancelled) return;
      activeModeRef.current = null;
      setAuthorizedMode(null);
      setStartupFailureCode(failureCode);
      setStartupStatus("error");
    };
    const run = async () => {
      let scope = initialScope?.tenantId && initialScope.branchId ? initialScope : readScope();
      for (let i = 0; !scope && i < SCOPE_WAIT_LIMIT && !cancelled; i += 1) {
        await wait(WAIT_STEP_MS);
        scope = initialScope?.tenantId && initialScope.branchId ? initialScope : readScope();
      }
      if (cancelled) return;
      if (!scope) return fail("POS-START-SCOPE");

      // Independent authenticated read-only startup requests overlap; features remain the only authorization gate.
      const warm = attempt === 0 ? startupReads : null;
      const optionalStartedAt = warm?.startedAt ?? performance.now();
      const profileTask=warm?.profileTask ?? fetchCurrentProductProfile(scope.tenantId).catch(()=>null);
      const orderTask=warm?.orderTask ?? boundedStartupFetch(SALES_MODE_ORDER_API,{method:"GET",credentials:"same-origin",cache:"no-store"}).then(async response=>response.ok?parseModeOrder(await response.json().catch(()=>null)):null).catch(()=>null);
      let payload: PosFeaturesSnapshot | null;
      if (warm) {
        const result = await warm.featureTask;
        if (cancelled) return;
        // A preloaded response must match this entry's authenticated tenant and branch.
        if (result.payload?.data && (result.payload.data.tenant_id !== scope.tenantId || result.payload.data.branch_id !== scope.branchId)) {
          return fail("POS-START-SCOPE");
        }
        // No stale authorization, including after a long session request. A denied
        // or missing response stays denied; an old success is fetched again.
        payload = result.payload?.data && performance.now() - result.completedAt > POS118_PREFETCH_MAX_AGE_MS
          ? await readFreshStartupFeatures(() => cancelled) : result.payload;
        if (payload?.data && (payload.data.tenant_id !== scope.tenantId || payload.data.branch_id !== scope.branchId)) return fail("POS-START-SCOPE");
      } else {
        payload = await readFreshStartupFeatures(() => cancelled);
      }
      if (cancelled) return;
      if (!payload?.data) return fail("POS-START-FEATURES");
      if (startupReads && (payload.data.tenant_id !== scope.tenantId || payload.data.branch_id !== scope.branchId)) return fail("POS-START-SCOPE");
      const customPolicy = payload.data.is_custom === true || payload.data.is_internal_test_full === true;
      launchedWithCustomPolicyRef.current = customPolicy;
      // Both fixed packages and CUSTOM must start in a mode the server grants.
      // Previously fixed packages fell back to "home" even when IT enabled
      // only general_sale; this could hide the approved grocery mode on entry.
      const grants = normalizeCustomPosSalesModes(payload.data.sales_modes);
      const features = payload.data.features ?? {};
      const authorizedGrants = {
        ...grants,
        takeaway: grants.takeaway && features.core_pos_sales === true,
        optical_retail: customPolicy && isAuthorizedOpticalRetailMode(payload.data),
        general_sale: grants.general_sale && features.core_pos_sales === true &&
          features[POS_MODE_FEATURES.general_sale] === true,
        dine_in: grants.dine_in && features[POS_MODE_FEATURES.dine_in] === true,
        buffet_table: grants.buffet_table && features[POS_MODE_FEATURES.buffet_table] === true,
        delivery: grants.delivery && features[POS_MODE_FEATURES.delivery] === true
      };
      // Resolved optional preferences are still used; unresolved requests may
      // wait only for the remaining overlap budget, not an extra 1.2 seconds.
      const remainingOptionalMs = Math.max(0, 1200 - (performance.now() - optionalStartedAt));
      const boundedProfile = startupReads ? settlePos118OptionalStartup(profileTask, null, remainingOptionalMs) : profileTask;
      const boundedOrder = startupReads ? settlePos118OptionalStartup(orderTask, null, remainingOptionalMs) : orderTask;
      let productProfile = readCachedProductProfile(scope.tenantId);
      try {
        const fetchedProfile = await boundedProfile;
        if (fetchedProfile) productProfile = fetchedProfile;
      } catch {
        // A profile lookup cannot grant a disabled CUSTOM mode.
      }
      if (cancelled) return;
      let order: PosSalesMode[] | null = null;
      try {
        order = await boundedOrder;
        if (order) {
          if (order) {
            try {
              window.localStorage.setItem(buildPosSalesModeOrderStorageKey(scope), JSON.stringify(order));
            } catch { /* Display order is optional and never grants a mode. */ }
          }
        }
      } catch { /* Fall back to display order only. */ }
      if (!order) {
        try {
          const raw = window.localStorage.getItem(buildPosSalesModeOrderStorageKey(scope));
          if (raw) order = normalizePosSalesModeOrder(JSON.parse(raw));
        } catch { order = null; }
      }
      if (cancelled) return;
      const authorizedMode = getAuthorizedCustomPosStartupMode(order ?? [], productProfile, authorizedGrants);
      if (!authorizedMode) return fail("POS-START-GRANTS");
      const preferred = getPreferredPosSalesMode(productProfile);
      const preferredControl = preferred === "home" ? "takeaway" : preferred;
      // Preserve existing profile preference only when IT actually grants it.
      const defaultMode: PosStartupSalesMode = !customPolicy &&
        shouldForcePreferredPosSalesMode(productProfile) &&
        authorizedGrants[preferredControl] ? preferred : authorizedMode;
      const reentry = resolvePos118SalesReentry({
        exactStationEntry: Boolean(startupReads),
        scope,
        read: key => window.localStorage.getItem(key),
        defaultMode,
        grants: authorizedGrants
      });
      const mode = reentry?.mode ?? defaultMode;
      setPos118Reentry(reentry ? { tableId: reentry.tableId } : null);
      // A restored cart is NOT an authorization bypass. The child applies the
      // authorized mode without submitting or deleting any existing transaction.
      setRetailWholesale(payload.data.is_custom === true && payload.data.retail_wholesale === true && mode === "general_sale");
      activeModeRef.current = mode;
      setAuthorizedMode(mode);
    };
    void run().catch(() => fail("POS-START-UNEXPECTED"));
    return () => {
      cancelled = true;
      activeModeRef.current = null;
    };
  }, [attempt, initialScope?.tenantId, initialScope?.branchId, startupReads]);

  // The IT admin can revoke a mode while an existing POS tab is open. The
  // server-backed policy refresh event fails closed, including for Optical.
  useEffect(() => {
    if (!authorizedMode) return;
    const onPolicyUpdated = (event: Event) => {
      const data = (event as CustomEvent<PosFeaturesSnapshot["data"]>).detail;
      if (!data) return;
      const isCustomNow = data.is_custom === true || data.is_internal_test_full === true;
      // Standard tenants are unaffected unless IT has since changed their
      // contract to CUSTOM. A CUSTOM -> standard transition must also revoke
      // the formerly authorized specialized mode until re-evaluation.
      if (!isCustomNow && !launchedWithCustomPolicyRef.current) return;
      const granted = normalizeCustomPosSalesModes(data.sales_modes);
      const features = data.features ?? {};
      const allowed = isCustomNow && (
        authorizedMode === "optical_retail" ? isAuthorizedOpticalRetailMode(data)
        : authorizedMode === "general_sale" ? granted.general_sale && features[POS_MODE_FEATURES.general_sale] === true
        : authorizedMode === "dine_in" ? granted.dine_in && features[POS_MODE_FEATURES.dine_in] === true
        : authorizedMode === "buffet_table" ? granted.buffet_table && features[POS_MODE_FEATURES.buffet_table] === true
        : authorizedMode === "delivery" ? granted.delivery && features[POS_MODE_FEATURES.delivery] === true
        : granted.takeaway && features.core_pos_sales === true
      );
      setRetailWholesale(allowed && data.is_custom === true && data.retail_wholesale === true && authorizedMode === "general_sale");
      if (allowed) return;
      activeModeRef.current = null;
      setAuthorizedMode(null);
      setStartupFailureCode("POS-START-GRANTS");
      setStartupStatus("error");
    };
    window.addEventListener("cpipos:pos-feature-policy-updated", onPolicyUpdated);
    return () => window.removeEventListener("cpipos:pos-feature-policy-updated", onPolicyUpdated);
  }, [authorizedMode]);

  return (
    <>
      {authorizedMode ? (pos118Reentry
        ? <SalesComponent lang={lang} startupMode={authorizedMode} onStartupModeReady={onReady} onStartupModeBlocked={onBlocked} retailWholesale={retailWholesale} pos118Reentry={pos118Reentry} />
        : <SalesComponent lang={lang} startupMode={authorizedMode} onStartupModeReady={onReady} onStartupModeBlocked={onBlocked} retailWholesale={retailWholesale} />) : null}
      {startupStatus !== "ready" ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-50 px-6"
          role={startupStatus === "error" ? "alert" : "status"}
          aria-live="polite" data-testid="pos-startup-mode-gate">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 text-center shadow-lg">
            <strong className="block text-lg font-bold text-slate-900">กำลังเตรียมหน้าขาย CpiPOS</strong>
            {startupStatus === "pending" ? (
              <p className="mt-3 text-sm text-slate-600">กำลังตรวจสิทธิ์และเปิดโหมดขายที่ได้รับอนุญาต…</p>
            ) : (
              <>
                <p className="mt-3 text-sm text-red-700">
                  {startupFailureCode === "POS-START-DRAFT"
                    ? "มีบิลหรือตะกร้าของโหมดเดิมที่ยังดำเนินการไม่เสร็จ ระบบคงข้อมูลไว้และไม่สลับโหมดอัตโนมัติ กรุณาตรวจสอบบิลค้างก่อน"
                    : startupFailureCode === "POS-START-REACT"
                    ? "ระบบตรวจสิทธิ์ผ่านแล้ว แต่ React ยังไม่ยืนยันการเปิดหน้าขาย โปรดตรวจสอบสถานะหน้าขาย"
                    : startupFailureCode === "POS-START-FEATURES"
                      ? "โหลดสิทธิ์จากเซิร์ฟเวอร์ไม่สำเร็จ กรุณาตรวจสอบ Session หรือการเชื่อมต่อ"
                      : "ยังไม่สามารถเปิดโหมดขายที่ได้รับอนุญาต กรุณาตรวจสอบสิทธิ์ใน IT Admin"}
                </p>
                {startupFailureCode
                  ? <p className="mt-2 font-mono text-xs text-slate-500" data-testid="pos-startup-failure-code">รหัสตรวจสอบ: {startupFailureCode}</p>
                  : null}
                <button type="button" className="mt-5 rounded-lg bg-blue-700 px-5 py-3 font-semibold text-white"
                  onClick={() => {
                    activeModeRef.current = null;
                    setAuthorizedMode(null);
                    setStartupStatus("pending");
                    setStartupFailureCode(null);
                    setAttempt((current) => current + 1);
                  }}>ตรวจสอบสิทธิ์อีกครั้ง</button>
              </>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
