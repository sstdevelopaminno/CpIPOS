import { isSuphalakCounterScope } from "./suphalak-counter-scope";
export const SUPHALAK_WHOLESALE_OPEN_EVENT = "cpipos:suphalak-wholesale-open";
export const SUPHALAK_WHOLESALE_EVENT = "cpipos:suphalak-wholesale-scan";
export const SUPHALAK_WHOLESALE_NOTE = "ขายส่ง";
export function suphalakWholesaleEnabled(tenant: unknown, branch: unknown, flag: unknown): boolean {
  return flag === "true" && isSuphalakCounterScope(tenant, branch);
}
function moneyMinor(raw: unknown): number | null {
  if ((typeof raw !== "number" && typeof raw !== "string") || !/^\d{1,10}(\.\d{1,2})?$/.test(String(raw))) return null;
  const n = Math.round(Number(raw) * 100);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
export function getSuphalakWholesaleQuote(retail: unknown, metadata: unknown) {
  const m = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {};
  const price = moneyMinor(m.rw_wholesale_price), base = moneyMinor(retail);
  if (price === null || price <= 0 || base === null || price > base) return { ok: false as const, code: "rw_wholesale_price_missing" };
  const rawMin = m.rw_wholesale_min_pieces;
  const min = rawMin == null || rawMin === "" ? 1 :
    typeof rawMin === "number" || (typeof rawMin === "string" && /^\d+$/.test(rawMin)) ? Number(rawMin) : NaN;
  if (!Number.isSafeInteger(min) || min < 1 || min > 9999) return { ok: false as const, code: "rw_wholesale_minimum_invalid" };
  return { ok: true as const, unitPrice: price / 100, minimum: min };
}
export function getSuphalakWholesalePrice(retail: unknown, metadata: unknown, quantity: number) {
  const quote = getSuphalakWholesaleQuote(retail, metadata);
  if (!quote.ok) return quote;
  if (!Number.isSafeInteger(quantity) || quantity < quote.minimum || quantity > 9999) return { ok: false as const, code: "rw_wholesale_minimum_not_met" };
  return quote;
}
export function validateSuphalakCounterLine(input: { mode: unknown; requestedPrice: unknown; quantity: number; retail: unknown; metadata: unknown; special: number | null }) {
  if (input.mode !== undefined && input.mode !== "wholesale") return {ok:false as const, code:"rw_wholesale_mode_invalid"};
  if (input.mode === "wholesale") {
    const p = getSuphalakWholesalePrice(input.retail,input.metadata,input.quantity);
    if (!p.ok) return p;
    if (moneyMinor(input.requestedPrice) !== moneyMinor(p.unitPrice)) return {ok:false as const,code:"rw_wholesale_price_changed"};
    return {ok:true as const,unitPrice:p.unitPrice};
  }
  // During the controlled rollout, unmarked retail rows must match a real
  // catalog price; removing the wholesale marker cannot bypass pricing.
  const retail = moneyMinor(input.retail);
  const requested = input.requestedPrice == null ? retail : moneyMinor(input.requestedPrice);
  const special = moneyMinor(input.special);
  if (retail === null || requested === null || (requested !== retail && requested !== special)) return {ok:false as const,code:"rw_retail_price_changed"};
  return {ok:true as const,unitPrice:requested / 100};
}

// Scoped scan acknowledgement. A minimum-pending scan has not mutated the cart.
export type SuphalakWholesaleScanResult = {
  requestId: string;
  status: "added" | "minimum" | "invalid" | "unavailable";
  lineQuantity?: number;
  stockRejected?: true;
};

// Do not consume Thai text or modified shortcuts on tablets; Windows HID
// recovery may use the physical G key on a Thai keyboard layout.
export function isSuphalakWholesaleShortcut(event: Pick<KeyboardEvent, "key" | "code" | "isComposing" | "ctrlKey" | "altKey" | "metaKey">, windows: boolean) {
  return !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey &&
    (event.key.toLowerCase() === "g" || (windows && event.code === "KeyG"));
}
