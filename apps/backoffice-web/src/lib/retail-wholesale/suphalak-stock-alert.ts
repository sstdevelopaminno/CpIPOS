// Presentation/readback helpers only; the existing stock transaction remains authoritative.
export const SUPHALAK_SCAN_STOCK_NOTICE_EVENT = "cpipos:suphalak-scan-stock-notice";
export const SUPHALAK_SCAN_STOCK_QUEUE_EVENT = "cpipos:suphalak-scan-stock-queue";

export type StockConflictLine = {
  productId: string;
  productName: string;
  barcode: string | null;
  requested: number | null;
  available: number | null;
};

export function knownStockNumber(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function stockAlertLevel(stock: unknown, reorderLevel: unknown): "out" | "low" | null {
  const units = knownStockNumber(stock);
  if (units === null) return null;
  if (units <= 0) return "out";
  const configured = knownStockNumber(reorderLevel);
  return units <= (configured !== null && configured > 0 ? configured : 5) ? "low" : null;
}

export function requestedStockUnits(items: readonly { product_id: string; quantity: number }[], productId: string): number | null {
  const matches = items.filter(item => item.product_id === productId);
  if (!matches.length || matches.some(item => !Number.isSafeInteger(item.quantity) || item.quantity <= 0)) return null;
  const sum = matches.reduce((total, item) => total + item.quantity, 0);
  return Number.isSafeInteger(sum) ? sum : null;
}

// Use only a confirmed scoped recipe quantity and stock value, not a stale cart/catalog guess.
export function confirmedStockUnits(onHand: unknown, perItem: unknown): number | null {
  const stock = knownStockNumber(onHand);
  const required = knownStockNumber(perItem);
  if (stock === null || required === null || required <= 0) return null;
  return Math.max(0, Math.floor(stock / required));
}

export function decodeStockConflict(value: unknown): StockConflictLine[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap(entry => {
    if (!entry || typeof entry !== "object" || typeof entry.productId !== "string" ||
        typeof entry.productName !== "string" || !entry.productName.trim()) return [];
    return [{
      productId: entry.productId,
      productName: entry.productName,
      barcode: typeof entry.barcode === "string" ? entry.barcode : null,
      requested: knownStockNumber(entry.requested),
      available: knownStockNumber(entry.available)
    }];
  });
}

// Share a single optional-read budget across authorization and readback, reserving
// response serialization/network time within the existing 15s checkout timeout.
export const STOCK_CONFLICT_CLIENT_TIMEOUT_MS = 15_000;
export async function boundedStockConflictReadback(args: {
  requestStartedAt: number;
  authorize: () => Promise<boolean>;
  readback: (signal: AbortSignal) => Promise<StockConflictLine[]>;
  maxExtraMs?: number;
}): Promise<StockConflictLine[] | null> {
  const deadline = Math.min(args.requestStartedAt + STOCK_CONFLICT_CLIENT_TIMEOUT_MS - 1000,
    Date.now() + (args.maxExtraMs ?? 1500));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function within<T>(fn: () => Promise<T>): Promise<T | null> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    try {
      return await Promise.race([
        fn(),
        new Promise<null>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(null); }, remaining); })
      ]);
    } catch { return null; }
    finally { if (timer !== undefined) clearTimeout(timer); }
  }
  // Do not start readback if mode authorization was denied, failed or timed out.
  if (await within(args.authorize) !== true) return null;
  return await within(() => args.readback(controller.signal)) ?? [];
}

export function stockConflictBlocksSale(available: number, allowNegativeStock: boolean): boolean {
  return !allowNegativeStock && available <= 0;
}

// An unresolved submission must never acquire a new request ID or payload.
// Compare the complete normalized input, including discount, member, shift, and lines.
export function matchesPilotCheckoutPayload(previous: unknown, current: unknown): boolean {
  return JSON.stringify(previous) === JSON.stringify(current);
}
