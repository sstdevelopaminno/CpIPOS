import { HUA_ORIENTATION_TENANT, HUA_ORIENTATION_BRANCH } from "../hua-pos-orientation";

// Presentation-only limits, smaller than the existing API's 500-ID cap to
// keep a GET query well below common proxy URL bounds.
export const POS118_CART_MEDIA_LIMIT = 100;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PUBLIC_ORIGIN = "https://deejlitaivfnsbwqdugy.supabase.co";

export function pos118CartMediaKey(enabled: boolean, items: readonly { product_id: string }[]): string {
  if (!enabled) return "";
  const ids = new Set<string>();
  for (const item of items) {
    if (typeof item?.product_id === "string" && ID.test(item.product_id)) ids.add(item.product_id);
    if (ids.size >= POS118_CART_MEDIA_LIMIT) break;
  }
  return [...ids].sort().join(",");
}

function publicImage(productId: string, value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    const prefix = `/storage/v1/object/public/product-media/${HUA_ORIENTATION_TENANT}/${HUA_ORIENTATION_BRANCH}/${productId}/`;
    if (url.origin === PUBLIC_ORIGIN && !url.username && !url.password && !url.search && !url.hash
      && url.pathname.startsWith(prefix) && url.pathname.length > prefix.length) return url.href;
  } catch { /* invalid image is optional */ }
  return undefined;
}

type MediaBody = { data?: { tenant_id?: unknown; branch_id?: unknown; images?: Record<string, { thumbnail_url?: unknown; image_url?: unknown } | undefined> } | null };

export function pos118CartMediaUrls(key: string, payload: unknown): Record<string, string> {
  const data = (payload as MediaBody | null)?.data;
  const urls: Record<string, string> = {};
  if (!key || data?.tenant_id !== HUA_ORIENTATION_TENANT || data.branch_id !== HUA_ORIENTATION_BRANCH || !data.images) return urls;
  for (const productId of key.split(",").slice(0, POS118_CART_MEDIA_LIMIT)) {
    if (!ID.test(productId)) continue;
    const asset = data.images[productId];
    const image = publicImage(productId, asset?.thumbnail_url) ?? publicImage(productId, asset?.image_url);
    if (image) urls[productId] = image;
  }
  return urls;
}
