import { calculateFoodTicketDelta, type FoodTicketLine } from "./food-ticket-delta";

const asObject = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_food_ticket_snapshot");
  return value as Record<string, unknown>;
};
const string = (value: unknown, max: number) => {
  if (typeof value !== "string" || value.length > max) throw new Error("invalid_food_ticket_text");
  return value;
};
const quantity = (value: unknown) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 999) throw new Error("invalid_food_ticket_quantity");
  return value;
};

/** Reads only the snapshot stored by the authoritative order writer. Until the
 * price/stock writer is shipped, configured or special legacy lines fail closed.
 * No parsing ingredient identity from free-form cashier notes. */
export function persistedFoodTicketLines(value: unknown): FoodTicketLine[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error("invalid_food_ticket_snapshot");
  return value.map(entry => {
    const item = asObject(entry);
    const choice = item.choice == null ? null : asObject(item.choice);
    if ((!choice && (item.requiresChoice !== false || item.requiresVariant !== false)) ||
        (choice && choice.priceKind !== "normal" && choice.priceKind !== "special"))
      throw new Error("food_ticket_authoritative_choice_required");
    if (choice && (!Array.isArray(choice.portions) || choice.portions.length > 20 ||
      (item.requiresChoice === true && choice.portions.length === 0))) throw new Error("invalid_food_ticket_portions");
    const portions = choice ? (choice.portions as unknown[]).map(part => {
      const portion = asObject(part);
      return { ingredientId: string(portion.ingredientId, 100), name: string(portion.name, 200),
        quantity: quantity(portion.portionCount) };
    }) : [];
    return { productId: string(item.productId, 100), name: string(item.name, 200),
      priceKind: choice?.priceKind === "special" ? "special" : "normal",
      portions, quantity: quantity(item.quantity), note: string(item.note, 500) };
  });
}
const escapeText = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
const printable = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();

export function prepareFoodTicketDocument(input: { current: unknown; previous: unknown;
  orderNo: string; orderType: "dine_in" | "takeaway"; tableName: string | null; revision: number;
  paperWidthMm: 58 | 80 }) {
  const delta = calculateFoodTicketDelta(persistedFoodTicketLines(input.previous), persistedFoodTicketLines(input.current));
  if (!delta.additions.length && !delta.cancellations.length) return null;
  const title = "ใบรายการอาหาร (ไม่ใช่ใบเสร็จ)";
  const location = input.orderType === "takeaway" ? "กลับบ้าน" : "โต๊ะ " + printable(input.tableName ?? "");
  if (input.orderType === "dine_in" && !printable(input.tableName ?? "")) throw new Error("food_ticket_table_name_required");
  const lines = [title, printable(input.orderNo), location, "รอบที่ " + input.revision, "------------------------"];
  const add = (heading: string, rows: typeof delta.additions) => {
    if (!rows.length) return;
    lines.push(heading);
    for (const row of rows) {
      lines.push(row.quantity + " x " + printable(row.name) + (row.priceKind === "special" ? " (พิเศษ)" : ""));
      for (const portion of row.portions) lines.push("  " + printable(portion.name) + " x " + portion.quantity);
      if (row.note.trim()) lines.push("  หมายเหตุ: " + printable(row.note));
    }
  };
  add("ยกเลิก / ลดจำนวน", delta.cancellations);
  add("สั่งเพิ่ม", delta.additions);
  const payloadText = lines.join("\n");
  const payloadHtml = '<!doctype html><html lang="th"><head><meta charset="utf-8"><style>' +
    '@page{size:' + input.paperWidthMm + 'mm auto;margin:0}body{box-sizing:border-box;width:' +
    (input.paperWidthMm - 6) + 'mm;margin:0;padding:2mm;font:700 15px sans-serif;color:#000;background:#fff}' +
    'div{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.4}</style></head><body>' +
    lines.map(line => "<div>" + escapeText(line) + "</div>").join("") + "</body></html>";
  if (payloadText.length > 32000 || payloadHtml.length > 128000) throw new Error("food_ticket_payload_too_large");
  return { payloadText, payloadHtml, delta };
}
