/** Derive a movement from a displayed balance, never an absolute database overwrite. */
export function rwCountedStockDelta(counted: string, displayed: number | null): number {
  if (!/^\d{1,9}$/.test(counted) || displayed === null || !Number.isSafeInteger(displayed) || displayed < 0) return NaN;
  const delta = Number(counted) - displayed;
  return Math.abs(delta) <= 999999999 ? delta : NaN;
}
