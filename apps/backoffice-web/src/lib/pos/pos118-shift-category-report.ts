import { summarizePos118ShiftCategories } from "./pos118-shift-feature-policy";

type SoldLine = {
  order_id: string;
  product_id: string | null;
  quantity: string | number;
  line_total: string | number;
  metadata?: unknown;
};
type Catalog = { id: string; category: string | null };

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const money = (satang: number) => (satang / 100).toFixed(2);
function cancelled(meta: unknown) {
  return meta !== null && typeof meta === "object" && "bill_line_state" in meta && meta.bill_line_state === "cancelled";
}
function printableCategory(value: string | null) {
  // Do not allow catalog control characters to inject raw printer commands.
  return value?.replace(/[\u0000-\u001f\u007f]/g, " ").trim() ?? null;
}

/**
 * This candidate uses catalog categories for legacy order lines. A persisted
 * sale-time snapshot does not yet exist for POS118. Explicitly label that
 * limitation instead of representing a later catalog edit as historical truth.
 * Only call with authenticated shift-scoped rows.
 */
export function buildPos118ShiftCategoryAppendix(lines: readonly SoldLine[], completedIds: readonly string[], catalog: readonly Catalog[]) {
  const categories = new Map(catalog.map(row => [row.id, printableCategory(row.category)]));
  const rows = summarizePos118ShiftCategories(lines.map(line => ({
    orderId: line.order_id,
    quantity: line.quantity,
    lineTotal: line.line_total,
    cancelled: cancelled(line.metadata),
    catalogCategory: line.product_id ? categories.get(line.product_id) : null
  })), completedIds);
  const heading = "สรุปยอดขายตามหมวดหมู่ (ก่อนส่วนลดท้ายบิล)";
  const note = "หมวดหมู่ตามทะเบียนสินค้าปัจจุบัน";
  const qty = (row: (typeof rows)[number]) => String(row.quantity) + (row.displayUnit ? " " + row.displayUnit : "");
  const text = ["", heading, ...(rows.length ? rows.map(row => row.category + " | " + qty(row) + " | " + money(row.grossSatang)) : ["ไม่มีรายการขาย"]), ...(rows.some(row => row.catalogFallback) ? [note] : [])].join("\n");
  const html = '<section style="margin-top:2mm;border-top:1px dashed #333;padding-top:2mm;overflow-wrap:anywhere"><div style="font-weight:700;text-align:center">' + escapeHtml(heading) + '</div>' +
    (rows.length ? rows.map(row => '<div style="border-bottom:1px dotted #777;padding:1mm 0;break-inside:avoid"><div style="font-weight:700">' + escapeHtml(row.category) + '</div><div style="display:flex;justify-content:space-between;gap:2mm"><span>จำนวน ' + escapeHtml(qty(row)) + '</span><strong>' + money(row.grossSatang) + '</strong></div></div>').join("") : '<p>ไม่มีรายการขาย</p>') +
    (rows.some(row => row.catalogFallback) ? '<div style="font-size:10px">' + escapeHtml(note) + '</div>' : '') + '</section>';
  return {text, html};
}
