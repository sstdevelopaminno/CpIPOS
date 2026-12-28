// Presentation/readback helpers only; the existing stock transaction remains authoritative.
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
