/** Server-side candidate. Only authoritative, persisted order and previous
 * confirmed revision snapshots may be supplied. No printer or queue access. */
export type FoodTicketLine = {
  productId: string; name: string; priceKind: "normal" | "special";
  portions: readonly { ingredientId: string; name: string; quantity: number }[];
  note: string; quantity: number;
};
type SnapshotLine = FoodTicketLine & { key: string };
type TicketDelta = { additions: SnapshotLine[]; cancellations: SnapshotLine[] };

function normalizedSnapshot(lines: readonly FoodTicketLine[]): Map<string, SnapshotLine> {
  if (lines.length > 100) throw new Error("food_ticket_line_limit");
  const byKey = new Map<string, SnapshotLine>();
  for (const line of lines) {
    if (!line.productId || !line.name.trim() ||
        !Number.isSafeInteger(line.quantity) || line.quantity <= 0 || line.quantity > 999 ||
        (line.priceKind !== "normal" && line.priceKind !== "special") ||
        line.note.length > 500 || line.portions.length > 20) throw new Error("invalid_food_ticket_line");
    const portions = [...line.portions].sort((a, b) => a.ingredientId.localeCompare(b.ingredientId));
    if (new Set(portions.map(p => p.ingredientId)).size !== portions.length ||
        portions.some(p => !p.ingredientId || !p.name.trim() || !Number.isSafeInteger(p.quantity) || p.quantity < 1 || p.quantity > 11)) throw new Error("invalid_food_ticket_portion");
    // Price amounts and transient DB row IDs do not trigger a new food ticket.
    // Special serving kind, selected portions and kitchen notes do.
    const note = line.note.trim();
    const key = JSON.stringify([line.productId, line.priceKind, portions.map(p => [p.ingredientId, p.quantity]), note]);
    const previous = byKey.get(key);
    const quantity = (previous?.quantity ?? 0) + line.quantity;
    if (quantity > 999) throw new Error("food_ticket_quantity_limit");
    byKey.set(key, { ...line, note, portions, quantity, key });
  }
  return byKey;
}

/** Confirmation 1 sends all items; later confirmations send only differences.
 * Removing or modifying a prepared item produces an explicit cancellation. */
export function calculateFoodTicketDelta(previous: readonly FoodTicketLine[], current: readonly FoodTicketLine[]): TicketDelta {
  const before = normalizedSnapshot(previous), after = normalizedSnapshot(current);
  const additions: SnapshotLine[] = [], cancellations: SnapshotLine[] = [];
  for (const [key, item] of after) {
    const delta = item.quantity - (before.get(key)?.quantity ?? 0);
    if (delta > 0) additions.push({ ...item, quantity: delta });
  }
  for (const [key, item] of before) {
    const delta = item.quantity - (after.get(key)?.quantity ?? 0);
    if (delta > 0) cancellations.push({ ...item, quantity: delta });
  }
  return { additions, cancellations };
}

/** Approval of a new revision creates one job. Queue claims/ACK are not
 * physical printing evidence; unknown attempts are never replayed silently. */
export function foodTicketReplayDecision(status: string): "reuse" | "operator_review_required" {
  return ["pending", "processing", "printing", "printed"].includes(status) ? "reuse" : "operator_review_required";
}
