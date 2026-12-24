import { isPos118ChoiceIngredient } from "./pos118-existing-choice";
export type Pos118Portion = { ingredient_id: string; quantity: number };
export type Pos118PortionRates = Record<string, Record<string, number>>;

// Order is significant: the first ingredient contains the included portion.
// Rate entries are totals for extra portions, not a guessed per-unit price.
export function quotePos118Portions(rates: Pos118PortionRates, portions: Pos118Portion[]): number | null {
  if (!portions.length || portions.length > 7) return null;
  let total = 0, count = 0;
  const seen = new Set<string>();
  for (const [index, item] of portions.entries()) {
    if (!isPos118ChoiceIngredient(item.ingredient_id) || seen.has(item.ingredient_id) ||
        !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 24 ||
        !Object.hasOwn(rates, item.ingredient_id)) return null;
    seen.add(item.ingredient_id);
    count += item.quantity;
    const extras = item.quantity - (index === 0 ? 1 : 0);
    const rate = extras === 0 ? 0 : rates[item.ingredient_id][String(extras)];
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || Math.abs(rate * 100 - Math.round(rate * 100)) > 0.000001) return null;
    total += Math.round(rate * 100);
  }
  return count <= 24 ? total / 100 : null;
}

export function changePos118Portions(rates: Pos118PortionRates, current: Pos118Portion[], id: string, delta: -1 | 1) {
  const next = current.map(item => ({...item}));
  const index = next.findIndex(item => item.ingredient_id === id);
  if (index < 0) { if (delta < 0) return current; next.push({ingredient_id:id, quantity:1}); }
  else if ((next[index].quantity += delta) === 0) next.splice(index, 1);
  return !next.length || quotePos118Portions(rates,next) !== null ? next : current;
}
export function pos118PortionLineKey(productId: string, portions: Pos118Portion[]) {
  return productId + "|portions:" + portions.map(p => p.ingredient_id + ":" + p.quantity).join(",");
}
export function parsePos118PortionLineKey(key: string): Pos118Portion[] | null {
  const index = key.indexOf("|portions:");
  if (index < 0) return null;
  const result = key.slice(index + 10).split(",").map(s => {
    const [ingredient_id, quantity] = s.split(":"); return {ingredient_id, quantity:Number(quantity)};
  });
  return result.length ? result : null;
}
