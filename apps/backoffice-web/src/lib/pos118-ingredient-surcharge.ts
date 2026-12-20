/** Pure POS-118 surcharge calculation. First selected portion is included in the base menu price.
 * Input is ordered by selection, not by catalog display order. Prices are integer satang,
 * not inventory cost. Invalid or unavailable configured pricing fails closed. */
export type Pos118IngredientSelection = { quantity: number; priceSatang: number | null };
export function calculatePos118IngredientSurcharge(items: readonly Pos118IngredientSelection[]): number | null {
  let free = 1;
  let total = 0;
  for (const item of items) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) return null;
    const included = Math.min(free, item.quantity);
    free -= included;
    const extra = item.quantity - included;
    if (!extra) continue;
    if (item.priceSatang === null || !Number.isSafeInteger(item.priceSatang) || item.priceSatang < 0) return null;
    total += item.priceSatang * extra;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}
