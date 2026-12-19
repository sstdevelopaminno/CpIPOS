import type { authoritativeRestaurantQuote, RestaurantSaleChoice } from "./sale-choice";

export type RestaurantSelection = Pick<RestaurantSaleChoice, "priceKind" | "includedIngredientId" | "extraPortions">;
export type RestaurantQuote = ReturnType<typeof authoritativeRestaurantQuote>;
export type RestaurantCartMeta = { selection: RestaurantSelection; expectedQuote: RestaurantQuote; note: string };
export type RestaurantCartItem = { cart_line_id?: string; product_id: string; name: string; quantity: number; price: number; notes?: string | null; restaurant?: RestaurantCartMeta };
export type RestaurantSaved = { orderId: string; orderNo: string; orderType: "dine_in" | "takeaway"; tableId: string | null;
  revision: number; duplicate?: boolean; subtotal: number; discountAmount: number; taxTotal: number; totalAmount: number;
  taxLines: { id: string; label: string; rate_pct: number; mode: "add_to_bill" | "deduct_from_bill"; amount: number }[];
  createdAt: string; member?: { id: string; name: string; phone: string; code: string; points: number; stamps: number } | null };
export type RestaurantTicketPreview = {
  order_id: string; preview_token: string; revision: number; job_id: string | null; job_status: string | null; can_confirm: boolean; can_inspect?: boolean; paper_verified?: boolean;
  delta: { additions: TicketLine[]; cancellations: TicketLine[] };
};
type TicketLine = { key: string; name: string; priceKind: "normal" | "special"; quantity: number; note: string;
  portions: { ingredientId: string; name: string; quantity: number }[] };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function selectionKey(s: RestaurantSelection) {
  return JSON.stringify([s.priceKind,s.includedIngredientId,[...s.extraPortions].sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId)).map(x=>[x.ingredientId,x.quantity])]);
}
export function formatRestaurantNotes(meta: RestaurantCartMeta) {
  return [meta.selection.priceKind === "special" ? "พิเศษ" : "",
    meta.expectedQuote.portions.map(p=>p.name+" x "+p.portionCount).join(", "),meta.note.trim()].filter(Boolean).join(" / ");
}
export function makeRestaurantCartItem(product: {id:string;name:string},quantity:number,lineId:string,meta:RestaurantCartMeta): RestaurantCartItem {
  return {cart_line_id:lineId,product_id:product.id,name:product.name,quantity,price:meta.expectedQuote.unitPriceSatang/100,notes:formatRestaurantNotes(meta),restaurant:meta};
}
export function restaurantCartRequestItems(items: readonly RestaurantCartItem[]) {
  const ids = new Set<string>();
  if(items.length>100) throw new Error("รายการอาหารเกิน 100 รายการ");
  return items.map(item=>{
    const meta=item.restaurant;
    if(!item.cart_line_id || !uuid.test(item.cart_line_id) || ids.has(item.cart_line_id) || !uuid.test(item.product_id) ||
      !Number.isSafeInteger(item.quantity)||item.quantity<1||item.quantity>999||!meta||
      !Number.isSafeInteger(meta.expectedQuote.unitPriceSatang)||meta.expectedQuote.unitPriceSatang!==Math.round(item.price*100) ||
      meta.note.length>500) throw new Error("โปรดเลือกตัวเลือกอาหารใหม่ก่อนบันทึก (พบรายการแบบเดิมหรือราคาที่ไม่ตรง)");
    ids.add(item.cart_line_id);
    return {cartLineId:item.cart_line_id,productId:item.product_id,quantity:item.quantity,
      note:meta.note.trim(),selection:meta.selection,expectedQuote:meta.expectedQuote};
  });
}
/** Never silently re-use a request ID for a different cart/revision. Unknown
 * network outcomes keep the exact submitted body until the server resolves it. */
export type RestaurantPendingSave = { signature:string; requestId:string };
export function restaurantSaveAttempt(previous:RestaurantPendingSave|null, signature:string, createId:()=>string): RestaurantPendingSave {
  if(previous && previous.signature!==signature) throw new Error("ยังไม่ทราบผลบันทึกครั้งก่อน กรุณากู้คืนรายการก่อนแก้ไข");
  return previous ?? {signature, requestId:createId()};
}
export function restaurantPreparationReady(preview:RestaurantTicketPreview, requireAcknowledged = false):boolean {
  return preview.revision>0 && (requireAcknowledged ? preview.job_status==="printed" : ["pending","processing","printing","retrying","printed"].includes(preview.job_status??"")) &&
    preview.delta.additions.length===0 && preview.delta.cancellations.length===0;
}
