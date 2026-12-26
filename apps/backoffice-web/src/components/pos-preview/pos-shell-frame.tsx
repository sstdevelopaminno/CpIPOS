"use client";

import { useEffect, useState } from "react";
import { useHuaOrientation } from "./hua-pos-orientation";
import type { ReactNode } from "react";
import { BrowserPrintAgent } from "@/components/printing/browser-print-agent";
import { PosShellSidebar } from "@/components/pos-preview/pos-shell-sidebar";
import type { Language } from "@/lib/i18n";

export type MainMenuPlacement = "left" | "top" | "bottom";

const POS_MAIN_MENU_PLACEMENT_KEY = "pos_main_menu_bar_position_v2";
const POS_MAIN_MENU_PLACEMENT_EVENT = "pos-main-menu-placement-updated";
const POS_ROLE_STORAGE_KEY = "pos_session_role_v1";
const POS_ROLE_EVENT_NAME = "pos-session-role-updated";

function parseMenuPlacement(value: string | null | undefined): MainMenuPlacement | null {
  if (value === "left" || value === "top" || value === "bottom") return value;
  return null;
}

function persistPlacementCookie(placement: MainMenuPlacement) {
  document.cookie = `${POS_MAIN_MENU_PLACEMENT_KEY}=${placement}; path=/; max-age=31536000; SameSite=Lax`;
}

export function PosShellFrame({
  children,
  lang,
  settingsLabel,
  initialPlacement = "left",
  managedPlacement = null,
  sessionRole = null,
  pos118ExpensesAllowed = false
}: {
  children: ReactNode;
  lang: Language;
  settingsLabel: string;
  initialPlacement?: MainMenuPlacement;
  managedPlacement?: MainMenuPlacement | null;
  sessionRole?: string | null;
  pos118ExpensesAllowed?: boolean;
}) {
  const [placement, setPlacement] = useState<MainMenuPlacement>(managedPlacement ?? initialPlacement);
  const { portraitActive } = useHuaOrientation();
  // Preserve an IT-managed position; otherwise use a scrollable top bar on narrow portrait.
  const effectivePlacement = portraitActive ? managedPlacement ?? "top" : placement;

  useEffect(() => {
    const normalizedRole = String(sessionRole ?? "").trim().toLowerCase();
    if (!normalizedRole) return;
    try {
      window.sessionStorage.setItem(POS_ROLE_STORAGE_KEY, normalizedRole);
      window.dispatchEvent(new CustomEvent(POS_ROLE_EVENT_NAME, { detail: { role: normalizedRole } }));
    } catch {
      // Sidebar still has server-side route/API protection if storage is unavailable.
    }
  }, [sessionRole]);

  useEffect(() => {
    const applyPlacement = (nextPlacement: MainMenuPlacement) => {
      setPlacement((current) => (current === nextPlacement ? current : nextPlacement));
      persistPlacementCookie(nextPlacement);
    };

    const applyManagedPlacement = () => {
      if (!managedPlacement) return false;
      try {
        window.localStorage.setItem(POS_MAIN_MENU_PLACEMENT_KEY, managedPlacement);
      } catch {
        // Cookie + React state are enough to enforce the MDM-managed placement.
      }
      applyPlacement(managedPlacement);
      return true;
    };

    const readPlacement = () => {
      if (applyManagedPlacement()) return;
      try {
        const storedPlacement = parseMenuPlacement(window.localStorage.getItem(POS_MAIN_MENU_PLACEMENT_KEY));
        const nextPlacement = storedPlacement ?? initialPlacement;
        if (!storedPlacement) {
          window.localStorage.setItem(POS_MAIN_MENU_PLACEMENT_KEY, nextPlacement);
        }
        applyPlacement(nextPlacement);
      } catch {
        applyPlacement(initialPlacement);
      }
    };

    const onPlacementUpdated = (event: Event) => {
      if (managedPlacement) {
        applyManagedPlacement();
        return;
      }
      const detail = (event as CustomEvent<{ placement?: string | null }>).detail;
      const nextPlacement = parseMenuPlacement(detail?.placement);
      if (!nextPlacement) return;
      applyPlacement(nextPlacement);
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== POS_MAIN_MENU_PLACEMENT_KEY) return;
      if (managedPlacement) {
        applyManagedPlacement();
        return;
      }
      applyPlacement(parseMenuPlacement(event.newValue) ?? "left");
    };

    readPlacement();
    window.addEventListener(POS_MAIN_MENU_PLACEMENT_EVENT, onPlacementUpdated as EventListener);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(POS_MAIN_MENU_PLACEMENT_EVENT, onPlacementUpdated as EventListener);
      window.removeEventListener("storage", onStorage);
    };
  }, [initialPlacement, managedPlacement]);

  const sidebar = <PosShellSidebar key="sidebar" lang={lang} settingsLabel={settingsLabel} placement={effectivePlacement} pos118ExpensesAllowed={pos118ExpensesAllowed} />;
  const content = (
    <section key="content" className={`pos-app-content-area pos-app-content-area--${effectivePlacement} flex min-h-0 min-w-0 flex-1 overflow-hidden`}>
      {children}
    </section>
  );

  return (
    <div className={`pos-app-frame pos-app-frame--${effectivePlacement} flex h-full min-h-0 w-full overflow-hidden`} data-menu-placement={effectivePlacement}>
      <BrowserPrintAgent />
      {effectivePlacement === "bottom" ? [content, sidebar] : [sidebar, content]}
    </div>
  );
}
