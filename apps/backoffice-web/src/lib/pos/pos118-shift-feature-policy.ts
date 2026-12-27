/**
 * Unmounted POS-118 shift-report/expense policy candidate (#866).
 * Inputs must be server-owned rows from an already-authorized shift. This
 * module is NOT an authorization, persistence, idempotency or close lock.
 */
type Decimal = string | number;
type SoldLine = {
  orderId: string;
  quantity: Decimal;
  lineTotal: Decimal;
  categorySnapshot?: string | null;
  catalogCategory?: string | null;
  cancelled?: boolean;
};
type Expense = {
  shiftId: string;
  quantity: Decimal;
  total: Decimal;
  voided: boolean;
};

function scaled(value: Decimal, places: number): number {
  const text = String(value).trim();
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(text);
  if (!match || (match[2]?.length ?? 0) > places) throw new Error("invalid_decimal");
  const units = Number(match[1] + (match[2] ?? "").padEnd(places, "0"));
  if (!Number.isSafeInteger(units)) throw new Error("decimal_overflow");
  return units;
}

function add(a: number, b: number): number {
  const result = a + b;
  if (!Number.isSafeInteger(result)) throw new Error("decimal_overflow");
  return result;
}

function label(value?: string | null): string {
  const v = String(value ?? "").trim();
  return v.length <= 160 && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : "";
}

const BOWL_CATEGORIES = new Set(["ก๋วยเตี๋ยวน้ำ", "ก๋วยเตี๋ยวแห้ง", "เกาเหลาน้ำ", "เกาเหลาแห้ง"]);

export function summarizePos118ShiftCategories(
  lines: readonly SoldLine[],
  completedOrderIds: readonly string[]
) {
  const allowed = new Set(completedOrderIds);
  const groups = new Map<string, {category: string; quantityScaled: number; grossSatang: number; catalogFallback: boolean}>();
  for (const line of lines) {
    if (!allowed.has(line.orderId) || line.cancelled === true) continue;
    const quantity = scaled(line.quantity, 6);
    const grossSatang = scaled(line.lineTotal, 2);
    if (quantity === 0) {
      if (grossSatang !== 0) throw new Error("zero_quantity_nonzero_total");
      continue;
    }
    const snapshot = label(line.categorySnapshot);
    const category = snapshot || label(line.catalogCategory) || "ไม่ระบุหมวดหมู่";
    const row = groups.get(category) ?? {category, quantityScaled: 0, grossSatang: 0, catalogFallback: false};
    row.quantityScaled = add(row.quantityScaled, quantity);
    row.grossSatang = add(row.grossSatang, grossSatang);
    row.catalogFallback ||= !snapshot;
    groups.set(category, row);
  }
  return [...groups.values()].sort((a, b)=>a.category.localeCompare(b.category,"th")).map(row=>({
    category: row.category,
    quantity: row.quantityScaled / 1_000_000,
    displayUnit: BOWL_CATEGORIES.has(row.category) ? "ชาม" : null,
    grossSatang: row.grossSatang,
    catalogFallback: row.catalogFallback
  }));
}

/** Entered total is already the complete amount of the expense row, not unit price. */
export function reconcilePos118Cash(args: {
  shiftId: string;
  openingCash: Decimal;
  confirmedCashSales: Decimal;
  expenses: readonly Expense[];
}) {
  if (!args.shiftId.trim()) throw new Error("missing_shift");
  let expenseSatang = 0;
  for (const row of args.expenses) {
    if (row.shiftId !== args.shiftId) throw new Error("expense_shift_mismatch");
    if (row.voided) continue;
    if (scaled(row.quantity, 6) === 0) throw new Error("invalid_expense_quantity");
    const amount = scaled(row.total, 2);
    if (amount === 0) throw new Error("invalid_expense_total");
    expenseSatang = add(expenseSatang, amount);
  }
  const grossCashSatang = add(scaled(args.openingCash,2),scaled(args.confirmedCashSales,2));
  return { expenseSatang, expectedCashSatang: add(grossCashSatang,-expenseSatang) };
}

/** Only the automatic sale-receipt enqueue uses this decision. The caller
 * must separately preserve payment, drawer, kitchen, QR and shift reports.
 * A failed policy lookup must not be silently treated as an absent setting.
 */
export function pos118AutoSaleReceiptEnabled(mode: "automatic" | "manual" | null): boolean {
  if (mode === "manual") return false;
  if (mode === "automatic" || mode === null) return true;
  throw new Error("invalid_receipt_mode");
}

/** The expense endpoint returns this code before any add RPC is invoked.
 * Keep the original idempotency key on all ambiguous failures (timeout, 5xx,
 * malformed response), and release it only for a definite input rejection. */
export function isPos118ExpenseInputRejected(status:number,code:unknown):boolean {
  return status===422&&code==="invalid_expense";
}

/** Same decimal constraints at the modal and API; the RPC independently validates. */
export function isPos118ExpenseDetailsValid(detail:unknown,quantity:unknown,amount:unknown):boolean {
  const decimal=(value:unknown,places:number)=>typeof value==="string"&&new RegExp(`^[0-9]{1,7}(\\.[0-9]{1,${places}})?$`).test(value)&&Number(value)>0&&Number(value)<=1000000;
  return typeof detail==="string"&&detail.trim().length>0&&detail.trim().length<=160&&decimal(quantity,6)&&decimal(amount,2);
}

/** The database records the immutable correction link in the original void reason. */
export function pos118ExpenseEditReason(replacementId:string,reason:string):string {
  return "edit:"+replacementId.toLowerCase()+": "+reason.trim();
}
