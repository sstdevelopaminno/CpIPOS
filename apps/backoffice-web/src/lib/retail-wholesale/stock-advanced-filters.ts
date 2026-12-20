export type ValueFilter = "all" | "present" | "missing";
export type StockFilter = "all" | "positive" | "zero" | "negative" | "unknown" | "low";
export type RwAdvancedFilters = {
  barcode: string;
  category: "all" | "present" | "missing";
  cost: ValueFilter;
  retail: ValueFilter;
  wholesale: ValueFilter;
  online: ValueFilter;
  special: ValueFilter;
  stock: StockFilter;
  dateField: "created_at" | "updated_at";
  from: string;
  to: string;
};
export const EMPTY_RW_FILTERS: RwAdvancedFilters = {
  barcode: "", category: "all", cost: "all", retail: "all", wholesale: "all",
  online: "all", special: "all", stock: "all", dateField: "updated_at", from: "", to: ""
};
type Row = {
  sku?: string | null;
  category?: string | null;
  rw_reference_cost?: number | null;
  rw_cost?: number | null;
  price?: number | null;
  rw_wholesale_price?: number | null;
  rw_online_price?: number | null;
  special_price?: number | null;
  stock_on_hand_units?: number | null;
  updated_at?: string;
  created_at?: string;
};
export function activeRwFilterCount(f: RwAdvancedFilters): number {
  return Number(!!f.barcode.trim()) + Number(f.category !== "all") +
    [f.cost, f.retail, f.wholesale, f.online, f.special, f.stock].filter(v => v !== "all").length +
    Number(!!f.from || !!f.to);
}
const present = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;
function matchesValue(filter: ValueFilter, value: unknown) {
  return filter === "all" || (filter === "present" ? present(value) : !present(value));
}
const bangkokDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit"
});
export function matchesRwAdvancedFilters(row: Row, f: RwAdvancedFilters, canSeeCost: boolean): boolean {
  if (f.barcode.trim() && !(row.sku ?? "").trim().toLowerCase().includes(f.barcode.trim().toLowerCase())) return false;
  if (f.category !== "all" && (!!row.category?.trim() !== (f.category === "present"))) return false;
  // Match the displayed cost: reference cost takes precedence over inventory average.
  // Staff without cost access cannot filter based on hidden values.
  if (canSeeCost && !matchesValue(f.cost, row.rw_reference_cost ?? row.rw_cost)) return false;
  if (!matchesValue(f.retail, row.price) || !matchesValue(f.wholesale, row.rw_wholesale_price) ||
      !matchesValue(f.online, row.rw_online_price) || !matchesValue(f.special, row.special_price)) return false;
  const qty = row.stock_on_hand_units;
  if (f.stock !== "all") {
    const known = typeof qty === "number" && Number.isFinite(qty);
    if (f.stock === "unknown") { if (known) return false; }
    else {
      if (!known) return false;
      if (f.stock === "zero" && qty !== 0) return false;
      if (f.stock === "negative" && qty >= 0) return false;
      if (f.stock === "positive" && qty <= 0) return false;
      if (f.stock === "low" && (qty <= 0 || qty >= 30)) return false;
    }
  }
  if (f.from || f.to) {
    if (f.from && f.to && f.from > f.to) return false;
    const timestamp = Date.parse(row[f.dateField] ?? "");
    if (!Number.isFinite(timestamp)) return false;
    const d = bangkokDay.formatToParts(new Date(timestamp));
    const part = (type: string) => d.find(p => p.type === type)?.value ?? "";
    const date = part("year") + "-" + part("month") + "-" + part("day");
    if ((f.from && date < f.from) || (f.to && date > f.to)) return false;
  }
  return true;
}

// Only use after the server has verified the product's private piece mapping.
// Preserve signed deficits for the scoped inventory audit; other scopes keep
// their established non-negative display policy.
export function normalizeVerifiedRwStockQuantity(raw: unknown, allowSigned: boolean): number | null {
  if (typeof raw !== "number" && (typeof raw !== "string" || !/^-?\d+(?:\.\d+)?$/.test(raw.trim()))) return null;
  const quantity = Number(raw);
  return Number.isSafeInteger(quantity) && (allowSigned || quantity >= 0) ? quantity : null;
}
