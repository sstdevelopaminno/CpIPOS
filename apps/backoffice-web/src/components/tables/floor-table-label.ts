import type { DiningTableItem } from "./types";
import type { Language } from "@/lib/i18n";
import { isPos118TableBranch, pos118TableDisplayCode } from "@/lib/pos/pos118-zone-table-number";

// Customer-specific presentation only: Hua noodle shop's two existing branches.
// Table identifiers, names, status and selection payloads remain unchanged.
const HUA_BRANCH_IDS = new Set([
  "46b17f9d-af09-4a2c-ab0c-578277b92476", // Lat Phrao 126
  "98845064-c288-42ad-bf7c-80185e40c90b" // Ramkhamhaeng 118
]);

export function isHuaTableBranch(branchId?: string | null) {
  return Boolean(branchId && HUA_BRANCH_IDS.has(branchId));
}

export function getFloorTableLabel(table: Pick<DiningTableItem, "branch_id" | "table_code" | "table_name" | "zone_id">, lang: Language) {
  if (isPos118TableBranch(table.branch_id)) {
    const code = pos118TableDisplayCode(table);
    const name = table.table_name?.trim();
    return { nameOnly: true, primary: name ? `${code} · ${name}` : code, secondary: null };
  }
  if (isHuaTableBranch(table.branch_id)) {
    return { nameOnly: true, primary: table.table_name?.trim() || (lang === "th" ? "โต๊ะไม่มีชื่อ" : "Unnamed table"), secondary: null };
  }
  return { nameOnly: false, primary: table.table_code, secondary: table.table_name ?? "-" };
}
