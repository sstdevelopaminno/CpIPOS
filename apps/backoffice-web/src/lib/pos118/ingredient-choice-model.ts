/** Read-only POS-118 picker contract. IDs and quantities are selections, never financial authorization. */
export type Pos118Choice = { ingredient_id: string; name: string; price_satang: number | null };
export type Pos118ChoiceSelection = { ingredient_id: string; quantity: number };
export const POS118_CHOICE_MAX = 100;
export function isPos118ChoiceUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
export function parsePos118Choices(raw: unknown): Pos118Choice[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > POS118_CHOICE_MAX) throw new Error("invalid_choice_catalog");
  const ids = new Set<string>(), names = new Set<string>();
  return raw.map(row => {
    if (!row || typeof row !== "object" || !isPos118ChoiceUuid(row.ingredient_id) ||
        typeof row.name !== "string" || !row.name.trim() || row.name !== row.name.trim() ||
        /[,\r\n]/u.test(row.name) || /^(stock:|__archived__:)/i.test(row.name) ||
        (row.price_satang !== null && (!Number.isSafeInteger(row.price_satang) || row.price_satang < 0 || row.price_satang > 9_999_999))) {
      throw new Error("invalid_choice_catalog");
    }
    const id = row.ingredient_id.toLowerCase(), nameKey = row.name.toLowerCase();
    if (ids.has(id) || names.has(nameKey)) throw new Error("ambiguous_choice_catalog");
    ids.add(id); names.add(nameKey);
    return { ingredient_id: id, name: row.name, price_satang: row.price_satang };
  });
}
export function changePos118Choice(items: readonly Pos118ChoiceSelection[], catalog: readonly Pos118Choice[], id: string, delta: number): Pos118ChoiceSelection[] {
  if ((delta !== 1 && delta !== -1) || !catalog.some(c => c.ingredient_id === id)) return [...items];
  const existing = items.find(item => item.ingredient_id === id);
  if (!existing) return delta === 1 ? [...items, { ingredient_id: id, quantity: 1 }] : [...items];
  const quantity = Math.min(99, existing.quantity + delta);
  if (quantity <= 0) return items.filter(item => item.ingredient_id !== id);
  return items.map(item => item.ingredient_id === id ? { ...item, quantity } : item);
}
/** Validate ordered selection against current catalog before any price preview. */
export function resolvePos118Choices(items: readonly Pos118ChoiceSelection[], catalog: readonly Pos118Choice[]) {
  if (items.length > POS118_CHOICE_MAX) return null;
  const seen = new Set<string>();
  const result = [];
  for (const item of items) {
    const candidate = catalog.find(c => c.ingredient_id === item.ingredient_id);
    if (!candidate || seen.has(item.ingredient_id) || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) return null;
    seen.add(item.ingredient_id);
    result.push({ name: candidate.name, quantity: item.quantity, priceSatang: candidate.price_satang });
  }
  return result;
}
