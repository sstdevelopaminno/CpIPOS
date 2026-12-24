// Product IDs remain authoritative in the order request. A client-only line key
// distinguishes meals with different, already-authorized ingredient choices.
export function tableQrVariantKey(productId: string, ingredientIds: string[]) {
  return productId + "|" + [...new Set(ingredientIds)].sort().join(",");
}
export function tableQrProductId(lineKey: string) {
  return lineKey.split("|", 1)[0];
}
export function tableQrProductQuantity(cart: Record<string, number>, productId: string) {
  return Object.entries(cart).reduce((total, [key, quantity]) =>
    tableQrProductId(key) === productId ? total + quantity : total, 0);
}
export function tableQrLineQuantity(cart: Record<string, number>, lineKey: string, delta: number, max: number) {
  const old = cart[lineKey] ?? 0;
  const remaining = Math.max(0, max - (tableQrProductQuantity(cart, tableQrProductId(lineKey)) - old));
  return Math.max(0, Math.min(remaining, old + delta));
}

export function aggregateTableQrProductQuantities(items: Array<{product_id: string; quantity: number}>) {
  const totals = new Map<string, number>();
  for (const item of items) totals.set(item.product_id, (totals.get(item.product_id) ?? 0) + item.quantity);
  return Array.from(totals, ([product_id, quantity]) => ({product_id, quantity}));
}
