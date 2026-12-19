// Device-local display preference only. Keep all linked recipe IDs and do not
// alter their quantity, pricing, stock deduction, or server recipe.
export function visibleIngredientOrder(available: readonly string[], saved: readonly string[]) {
  const active = new Set(available);
  return [...new Set([...saved.filter(id => active.has(id)), ...available])];
}

export function moveIngredientOrder(saved: readonly string[], available: readonly string[], id: string, direction: -1 | 1) {
  const visible = visibleIngredientOrder(available, saved);
  const from = visible.indexOf(id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= visible.length) return [...saved];
  const order = [...new Set([...saved, ...available])];
  const a = order.indexOf(id);
  const b = order.indexOf(visible[to]);
  [order[a], order[b]] = [order[b], order[a]];
  return order;
}
