"use client";

import { useEffect, useMemo, useState } from "react";
import { pos118CartMediaKey, pos118CartMediaUrls } from "@/lib/pos/pos118-cart-media";

const EMPTY: Record<string, string> = {};
const DEBOUNCE_MS = 180;
const TIMEOUT_MS = 3000;

export function usePos118CartMedia(enabled: boolean, items: readonly { product_id: string }[]) {
  const key = useMemo(() => pos118CartMediaKey(enabled, items), [enabled, items]);
  const [result, setResult] = useState<{ key: string; urls: Record<string, string> } | null>(null);
  useEffect(() => {
    if (!key) return;
    // One bounded read per distinct cart product set; repeated quantities do
    // not re-fetch. No storage quota/warming, polling or checkout dependency.
    const controller = new AbortController();
    let cancelled = false;
    let timeout: number | undefined;
    const debounce = window.setTimeout(() => {
      timeout = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
      void fetch(`/api/pos/product-media?product_ids=${encodeURIComponent(key)}`, {
        cache: "no-store", credentials: "include", signal: controller.signal
      }).then(async response => {
        if (!response.ok) return null;
        return response.json();
      }).then(payload => {
        if (!cancelled && !controller.signal.aborted) setResult({ key, urls: pos118CartMediaUrls(key, payload) });
      }).catch(() => {
        if (!cancelled) setResult({ key, urls: EMPTY });
      }).finally(() => {
        if (timeout !== undefined) window.clearTimeout(timeout);
      });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(debounce);
      if (timeout !== undefined) window.clearTimeout(timeout);
      controller.abort();
    };
  }, [key]);
  return enabled && key && result?.key === key ? result.urls : EMPTY;
}

export function Pos118CartThumbnail({ name, url }: { name: string; url?: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!url || url === failedUrl) return <>{name.slice(0, 1).toUpperCase()}</>;
  // Native browser thumbnail: avoid an image proxy or optimizer request on
  // the checkout path. Existing media is already a bounded WebP thumbnail.
  // eslint-disable-next-line @next/next/no-img-element
  return <img key={url} src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
    className="h-full w-full rounded-[inherit] object-cover" onError={() => setFailedUrl(url)} />;
}
