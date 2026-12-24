"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { parsePosOrientation, supportsPortrait } from "@/lib/hua-pos-orientation";
import type { PosOrientation } from "@/lib/hua-pos-orientation";
import { useViewportSize } from "@/lib/viewport-hooks";

type OrientationBridge = { requestOrientation: (mode: PosOrientation) => void };
function nativeBridge() {
  if (typeof window === "undefined") return null;
  const bridge = (window as Window & { CpiposOrientation?: OrientationBridge }).CpiposOrientation;
  return typeof bridge?.requestOrientation === "function" ? bridge : null;
}
function legacyAndroidLocked() {
  return typeof navigator !== "undefined" && /CpIPOS-(AndroidPOS|Tablet)\//.test(navigator.userAgent) && !nativeBridge();
}
type OrientationContextValue = {
  enabled: boolean; mode: PosOrientation; portraitActive: boolean; legacyLocked: boolean; error: boolean;
  setMode: (mode: PosOrientation) => void;
};
// Exact server-issued Custom scope key for the registered HUA 002 POS-118 station.
// Presentation only: no entitlement, transaction, printer, or session changes.
const POS118_CUSTOM_UI_SCOPE_KEY = "cpipos:hua-orientation:v1:81c69db0-930a-4312-9319-80fcf61b4449:98845064-c288-42ad-bf7c-80185e40c90b:03af6b52-18e3-4a55-a480-8d10ba51d354";
const OrientationContext = createContext<OrientationContextValue>({ enabled: false, mode: "landscape", portraitActive: false, legacyLocked: false, error: false, setMode: () => {} });
export function useHuaOrientation() { return useContext(OrientationContext); }

export function HuaOrientationRoot({ scopeKey, children }: { scopeKey: string | null; children: ReactNode }) {
  const [preference, setPreference] = useState<{ key: string | null; mode: PosOrientation }>({ key: null, mode: "landscape" });
  const [legacyLocked, setLegacyLocked] = useState(false);
  const [error, setError] = useState(false);
  const viewport = useViewportSize();
  const enabled = Boolean(scopeKey);
  const mode = preference.key === scopeKey && enabled ? preference.mode : "landscape";
  const select = useCallback((next: PosOrientation) => {
    if (!scopeKey || (next === "portrait" && legacyAndroidLocked())) return;
    setError(false);
    setPreference({ key: scopeKey, mode: next });
    try { window.localStorage.setItem(scopeKey, next); } catch { /* preference is optional */ }
    try { nativeBridge()?.requestOrientation(next); } catch { setError(true); }
  }, [scopeKey]);

  useEffect(() => {
    if (!scopeKey) { try { nativeBridge()?.requestOrientation("landscape"); } catch { /* legacy unchanged */ } return; }
    const locked = legacyAndroidLocked();
    setLegacyLocked(locked);
    let next: PosOrientation = "landscape";
    try { next = locked ? "landscape" : parsePosOrientation(window.localStorage.getItem(scopeKey)); } catch { /* default */ }
    const onResult = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== "denied") return;
      setError(true);
      // A transient native denial must not overwrite this station’s saved preference.
      if (scopeKey === POS118_CUSTOM_UI_SCOPE_KEY) return;
      setPreference({ key: scopeKey, mode: "landscape" });
      try { window.localStorage.setItem(scopeKey, "landscape"); } catch { /* optional */ }
      try { nativeBridge()?.requestOrientation("landscape"); } catch { /* keep safe default */ }
    };
    window.addEventListener("cpipos-orientation-result", onResult);
    setPreference({ key: scopeKey, mode: next });
    try { nativeBridge()?.requestOrientation(next); } catch { setError(true); }
    let lastResume = 0;
    const reapplyOnResume = () => {
      if (scopeKey !== POS118_CUSTOM_UI_SCOPE_KEY || document.visibilityState !== "visible" || legacyAndroidLocked()) return;
      if (Date.now() - lastResume < 1_000) return;
      lastResume = Date.now();
      try {
        const saved = parsePosOrientation(window.localStorage.getItem(scopeKey));
        nativeBridge()?.requestOrientation(saved);
      } catch { setError(true); }
    };
    if (scopeKey === POS118_CUSTOM_UI_SCOPE_KEY) {
      document.addEventListener("visibilitychange", reapplyOnResume);
      window.addEventListener("pageshow", reapplyOnResume);
    }
    return () => {
      window.removeEventListener("cpipos-orientation-result", onResult);
      document.removeEventListener("visibilitychange", reapplyOnResume);
      window.removeEventListener("pageshow", reapplyOnResume);
    };
  }, [scopeKey]);

  // Mobile keyboard may shorten innerHeight. Prefer real sensor orientation on touch mobile.
  const physicalPortrait = typeof window !== "undefined" && /Android|iPhone|iPad|Mobile/.test(navigator.userAgent)
    ? window.screen.orientation?.type?.startsWith("portrait") ?? null : null;
  const portraitActive = enabled && mode === "portrait" && supportsPortrait(viewport.width, viewport.height, physicalPortrait);
  return (
    <OrientationContext.Provider value={{ enabled, mode, portraitActive, legacyLocked, error, setMode: select }}>
      <main className="pos-app-root flex h-screen w-screen overflow-hidden bg-slate-50" data-hua-portrait-active={portraitActive ? "true" : undefined} data-hua-pos118-ui={scopeKey === POS118_CUSTOM_UI_SCOPE_KEY ? "true" : undefined}>
        {children}
      </main>
    </OrientationContext.Provider>
  );
}

export function HuaOrientationChoices({ th }: { th: boolean }) {
  const { enabled, mode, setMode, legacyLocked, error } = useHuaOrientation();
  if (!enabled) return null;
  return <div className="grid gap-2">
    <div className="grid grid-cols-2 gap-2">
      {(["landscape", "portrait"] as const).map(value => (
        <button key={value} type="button" aria-pressed={mode === value} disabled={legacyLocked && value === "portrait"}
          className={`min-h-12 rounded-xl border p-2 text-sm font-semibold ${mode === value ? "border-blue-600 bg-blue-50 text-blue-800" : "border-slate-200 bg-white text-slate-700"} disabled:opacity-50`}
          onClick={() => setMode(value)}>
          {value === "portrait" ? (th ? "แนวตั้ง" : "Portrait") : (th ? "แนวนอน" : "Landscape")}
        </button>
      ))}
    </div>
    <p className="text-xs leading-5 text-slate-500">{legacyLocked ? (th ? "แอปนี้ยังล็อกแนวนอน กรุณาใช้ APK ทดสอบที่รองรับแนวตั้ง" : "This APK is landscape-only; install the approved orientation test build.") : (th ? "บันทึกเฉพาะเครื่องนี้ หากใช้เว็บให้หมุนเครื่องตามแนวที่เลือก" : "Saved on this device. In a browser, rotate the device to match.")}</p>
    {error ? <p role="alert" className="text-sm font-semibold text-red-700">{th ? "เครื่องยังไม่อนุญาตให้ปรับแนวตั้ง กรุณาลองใหม่" : "Portrait is not authorized on this device. Please retry."}</p> : null}
  </div>;
}

export function HuaOrientationSettings({ th }: { th: boolean }) {
  const { enabled } = useHuaOrientation();
  if (!enabled) return null;
  return <details className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
    <summary className="min-h-11 cursor-pointer font-bold text-slate-900">
      {th ? "สลับ UI แนวตั้ง / แนวนอน" : "Portrait / landscape layout"}
    </summary>
    <div className="mt-2"><HuaOrientationChoices th={th} /></div>
  </details>;
}
