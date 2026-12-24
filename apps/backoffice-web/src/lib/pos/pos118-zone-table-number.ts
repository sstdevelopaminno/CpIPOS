// Scoped legacy numbering: keep the existing branch-unique table codes and
// table IDs (including all printed QR links and historical order references).
import { POS118_CHOICE_SCOPE } from "./pos118-existing-choice";
type Row = { zone_id?: string | null; table_code?: string | null };
const legacy: Record<string, { first: number; last: number }> = {
  "7532eed4-a6fd-4820-8cdd-8e54d034b021": { first: 1, last: 5 },
  "a33f7ef8-0b5a-4b31-bc19-4fa54e0566e9": { first: 6, last: 17 },
  "2f10d138-d5b1-416b-a9c5-f14f941698b0": { first: 18, last: 18 }
};
export const isPos118TableBranch = (branchId?: string | null) => branchId === POS118_CHOICE_SCOPE.branch_id;
const prefix = (zoneId: string) => "Z" + zoneId.slice(0, 8) + "-";
export function pos118ZoneTableNumber(row: Row): number | null {
  const code = String(row.table_code ?? "");
  if (!row.zone_id) return /^\d+$/.test(code) ? Number(code) : null;
  const p = prefix(row.zone_id);
  if (code.startsWith(p) && /^\d+$/.test(code.slice(p.length))) return Number(code.slice(p.length));
  const range = legacy[row.zone_id];
  const n = /^\d+$/.test(code) ? Number(code) : NaN;
  return range && n >= range.first && n <= range.last ? n - range.first + 1 : null;
}
export function nextPos118ZoneTableNumber(rows: Row[], zoneId: string) {
  // Include every historical reservation in this zone even if removed, so a
  // legacy number is never silently reassigned to a different table.
  const range = legacy[zoneId];
  return 1 + rows.filter(row => row.zone_id === zoneId).reduce((max, row) => Math.max(max, pos118ZoneTableNumber(row) ?? 0), range ? range.last - range.first + 1 : 0);
}
export function nextPos118UnzonedTableNumber(rows: Row[]) {
  // Unassigned tables use the old numeric sequence, including legacy numeric
  // codes reserved by any zone, but not newly generated zone-prefixed codes.
  return 1 + rows.reduce((max, row) => {
    const code = String(row.table_code ?? "");
    return /^\d+$/.test(code) ? Math.max(max, Number(code)) : max;
  }, 0);
}
export function pos118ZoneTableCode(zoneId: string, number: number) {
  return prefix(zoneId) + number;
}
export function pos118TableDisplayCode(row: Row) {
  return String(pos118ZoneTableNumber(row) ?? row.table_code ?? "");
}

/** Human-facing label only; never replace table_code or table_id in storage,
 * keys, transactions, QR URLs or any request used to identify a table. */
export function pos118ScopedTableLabel(
  scope: { tenant_id?: string | null; branch_id?: string | null },
  row: Row & { table_name?: string | null }
): string | null {
  if (scope.tenant_id !== POS118_CHOICE_SCOPE.tenant_id || !isPos118TableBranch(scope.branch_id)) return null;
  const number = pos118TableDisplayCode(row).trim();
  const name = row.table_name?.trim() ?? "";
  return [number, name && name !== number ? name : ""].filter(Boolean).join(" · ") || null;
}
