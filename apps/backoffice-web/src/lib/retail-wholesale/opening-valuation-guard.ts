// Marker derived from database product metadata, never from an incoming cart.
// Absence is the normal legacy product state; it is not proof of verified cost.
// SQL ledger fences must remain authoritative at the actual transaction boundary.
export function isPendingOpeningValuation(metadata: unknown): boolean {
  return metadata !== null && typeof metadata === "object" && !Array.isArray(metadata) &&
    (metadata as Record<string, unknown>).rw_opening_valuation_status === "pending_cost";
}
