"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { KitchenKds } from "@/components/kitchen/kitchen-kds";
import type { AppLanguage } from "@/lib/app-language-client";

const KITCHEN_RETURN_MARKER_KEY = "pos_returning_from_kitchen_v1";

export function PosKitchenScreen({ language = "th", preloadSales = false }: { language?: AppLanguage; preloadSales?: boolean }) {
  const router = useRouter();
  useEffect(() => {
    window.sessionStorage.setItem(KITCHEN_RETURN_MARKER_KEY, "1");
  }, []);

  useEffect(() => {
    if (!preloadSales) return;
    // Prepare the client chunk and Next route while kitchen is idle. The sales
    // entry still checks current session, device, shift and fresh entitlements.
    const warm = () => {
      void import("@/components/pos/pos-sales-module").catch(() => undefined);
      router.prefetch("/preview/pos");
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warm, { timeout: 1200 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(warm, 1500);
    return () => window.clearTimeout(id);
  }, [preloadSales, router]);

  return <KitchenKds defaultLanguage={language} />;
}
