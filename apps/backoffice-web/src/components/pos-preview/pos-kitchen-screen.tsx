"use client";

import { useEffect } from "react";
import { KitchenKds } from "@/components/kitchen/kitchen-kds";
import type { AppLanguage } from "@/lib/app-language-client";

const KITCHEN_RETURN_MARKER_KEY = "pos_returning_from_kitchen_v1";

export function PosKitchenScreen({ language = "th", preloadSales = false }: { language?: AppLanguage; preloadSales?: boolean }) {
  useEffect(() => {
    window.sessionStorage.setItem(KITCHEN_RETURN_MARKER_KEY, "1");
  }, []);

  useEffect(() => {
    if (!preloadSales) return;
    // The kitchen screen must paint first. Warm only the JS, not sales/session
    // data; the ordinary server gate still runs when staff returns to sales.
    const warm = () => { void import("@/components/pos/pos-sales-module").catch(() => undefined); };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warm);
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(warm, 1500);
    return () => window.clearTimeout(id);
  }, [preloadSales]);

  return <KitchenKds defaultLanguage={language} />;
}
