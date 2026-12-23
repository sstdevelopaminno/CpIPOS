/**
 * Source-only canonical payment-notice contract for the private POS-118 pilot.
 * The caller MUST load these rows with a fresh authorized server session.
 * No queue, payment, QR, renderer, or hardware side effects occur here.
 */
export const POS118_NOTICE_SOURCE = "pos118_verified_payment_notice";
export const POS118_NOTICE_DOCUMENT = "payment_notice";
export const POS118_NOTICE_ITEM_LIMIT = 200;

// Match the existing dine-in replacement transaction: cancelled history
// is retained with quantity zero; legacy active rows may lack the state key.
// Apply both filters in the database BEFORE ordering/limiting the bill.
export function activePos118NoticeLineQuery<T extends {
  gt(column: string, value: number): T;
  or(filters: string): T;
}>(query: T): T {
  return query.gt("quantity", 0)
    .or("metadata->>bill_line_state.is.null,metadata->>bill_line_state.neq.cancelled");
}

type Money = number | string | null;
export type NoticeOrderRow = {
  id: string; tenant_id: string; branch_id: string; shift_id: string | null;
  order_no: string; status: string; total_amount: Money; grand_total: Money;
  paid_total: Money; discount_amount: Money; tax_total: Money;
  payment_completed_at: string | null; created_at: string; updated_at: string;
  table_id: string | null;
};
export type NoticeItemRow = {
  id: string; tenant_id: string; branch_id: string; order_id: string;
  name: string; quantity: Money; unit_price: Money; line_total: Money; notes: string | null;
};
type NoticeContext = {tenantId:string; branchId:string; shiftId:string; orderId:string};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function invalid(): never { throw new Error("pos118_notice_snapshot_invalid"); }
function numberValue(value: Money): number {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value))) return invalid();
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER / 100) return invalid();
  return n;
}
function satang(value: Money): number {
  const n = numberValue(value);
  const result = Math.round(n * 100);
  if (!Number.isSafeInteger(result) || Math.abs(n * 100 - result) > 0.00001) return invalid();
  return result;
}
function displayText(value: string, maximum: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) return invalid();
  return value.trim();
}
function validDate(value: string) {
  return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
}

export function canonicalPos118Notice(input: {
  context: NoticeContext; order: NoticeOrderRow; items: readonly NoticeItemRow[];
  tableLabel: string | null; hasPaymentRecord: boolean;
}) {
  const {context:c, order:o, items} = input;
  if (![c.tenantId,c.branchId,c.shiftId,c.orderId].every(id=>UUID.test(id)) ||
      o.id!==c.orderId || o.tenant_id!==c.tenantId || o.branch_id!==c.branchId || o.shift_id!==c.shiftId ||
      !["draft","queued","preparing"].includes(o.status) || o.payment_completed_at!==null ||
      input.hasPaymentRecord || !validDate(o.created_at) || !validDate(o.updated_at) ||
      (o.table_id!==null && !UUID.test(o.table_id))) return invalid();
  // This pilot only supports a completely unpaid bill. Partial/unknown payments
  // must remain on the existing cashier reconciliation path rather than print
  // an ambiguous amount or mark a payment complete.
  const total = satang(o.grand_total ?? o.total_amount);
  if (total<=0 || satang(o.paid_total ?? 0)!==0) return invalid();
  const discount=satang(o.discount_amount ?? 0), tax=satang(o.tax_total ?? 0);
  if (!items.length || items.length>POS118_NOTICE_ITEM_LIMIT) return invalid();
  const ids=new Set<string>();
  const lines=items.map(item=>{
    if (!UUID.test(item.id) || ids.has(item.id) || item.order_id!==o.id ||
        item.tenant_id!==c.tenantId || item.branch_id!==c.branchId) return invalid();
    ids.add(item.id);
    const quantity=numberValue(item.quantity);
    if (quantity<=0) return invalid();
    if (item.notes!==null && (typeof item.notes!=="string" || item.notes.length>2000 || /\u0000/.test(item.notes))) return invalid();
    return {name:displayText(item.name,256),quantity,unitPrice:satang(item.unit_price)/100,
      lineTotal:satang(item.line_total)/100,note:item.notes};
  });
  if (o.table_id!==null && input.tableLabel===null) return invalid();
  if (o.table_id===null && input.tableLabel!==null) return invalid();
  return {
    order:{id:o.id,order_no:displayText(o.order_no,128),created_at:o.created_at,
      table_label:input.tableLabel===null?null:displayText(input.tableLabel,128),
      total_amount:total/100,discount_amount:discount/100,tax_amount:tax/100},
    items:lines,
    orderVersion:o.updated_at,
    // One private pilot notice job per order, not an invitation to replay a
    // failed/unknown physical spool. A changed order requires reconciliation.
    idempotencyKey:"pos118-verified-payment-notice:"+o.id,
    metadata:{document_type:POS118_NOTICE_DOCUMENT,request_source:POS118_NOTICE_SOURCE,
      payment_status:"pending",paper_width_mm:80,payload_format:"payment_notice_html_v1"},
    // Only a separately verified server payment-account/intent QR may be added
    // in the future. Never use a caller's image, account, payment URL or HTML.
    qrDataUri:null,accountLabel:null,promptPayLabel:null
  } as const;
}
