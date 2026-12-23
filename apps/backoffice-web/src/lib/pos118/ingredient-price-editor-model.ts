/** Sale surcharge price input. Currency amounts are integer satang; null is unset, not zero. */
export const POS118_PRICE_MAX_SATANG = 9_999_999;
export function isPos118ConfiguredPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= 0 && value <= POS118_PRICE_MAX_SATANG;
}
export function parsePos118PriceBaht(value: string): number | null {
  if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const satang = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return isPos118ConfiguredPrice(satang) ? satang : null;
}
export function formatPos118PriceBaht(value: number | null): string {
  if (value === null) return "";
  if (!isPos118ConfiguredPrice(value)) throw new Error("invalid_ingredient_price");
  return Math.floor(value / 100) + "." + String(value % 100).padStart(2, "0");
}

/** The caller will provide an authenticated, scoped server adapter. No direct DB access here. */
export type Pos118IngredientPriceAccess = {
  read(ingredientId: string, signal: AbortSignal): Promise<unknown>;
  save(ingredientId: string, priceSatang: number, signal: AbortSignal): Promise<unknown>;
};
export const POS118_PRICE_REQUEST_TIMEOUT_MS = 8000;
export async function runPos118PriceRequest<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  controller: AbortController,
  timeoutMs = POS118_PRICE_REQUEST_TIMEOUT_MS
): Promise<T> {
  const { signal } = controller;
  if (signal.aborted) throw new Error("ingredient_price_request_aborted");
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error("ingredient_price_request_aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        if (signal.aborted) throw new Error("ingredient_price_request_aborted");
        return operation(signal);
      }),
      aborted
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}
export function readPos118PriceResult(value: unknown): number | null {
  if (value === null || isPos118ConfiguredPrice(value)) return value;
  throw new Error("ingredient_price_response_invalid");
}
export function confirmPos118PriceSave(value: unknown, expected: number): number {
  if (!isPos118ConfiguredPrice(expected) || value !== expected) {
    throw new Error("ingredient_price_save_unconfirmed");
  }
  return expected;
}
