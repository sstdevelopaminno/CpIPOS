/** Optical LAK catalog uses its own stock ledger; never fall back to recipe stock. */
export type OpticalStockBin = {product_id:string|null;currency_code:string|null;on_hand:number|null;reserved:number|null};
export function opticalSellableStock(rows:readonly OpticalStockBin[],productIds:readonly string[]):Map<string,number>{
 const result=new Map<string,number>(productIds.map(id=>[id,0] as const));
 const seen=new Set<string>();
 for(const row of rows){
  const id=row.product_id;
  if(!id||!result.has(id))continue;
  if(seen.has(id)){result.set(id,0);continue;}
  seen.add(id);
  if(row.currency_code!=="LAK"||typeof row.on_hand!=="number"||typeof row.reserved!=="number"||
    !Number.isSafeInteger(row.on_hand)||!Number.isSafeInteger(row.reserved)||
    row.on_hand<0||row.reserved<0||row.reserved>row.on_hand)continue;
  result.set(id,row.on_hand-row.reserved);
 }
 return result;
}
/** Explicit operator messages; unknown outcomes still require ledger review. */
export function opticalCheckoutFailure(message:string){
 if(message.includes("OPTICAL_PAYMENT_SERVICE_ROLE_REQUIRED"))
  return {code:"optical_payment_service_unavailable",status:503,message:"Optical payment service is unavailable. Contact IT; verify the original bill before retrying. Do not collect cash twice."};
 if(message.includes("OPTICAL_PAYMENT_INSUFFICIENT_AVAILABLE_STOCK")||message.includes("OPTICAL_PAYMENT_STOCK_NOT_RECEIVED")||message.includes("OPTICAL_PAYMENT_STOCK_CONCURRENT_CHANGE"))
  return {code:"optical_payment_stock_unavailable",status:409,message:"Optical stock is unavailable. Verify the actual stock and original bill before retrying; do not collect payment again."};
 if(message.includes("OPTICAL_PAYMENT_ORDER_INVALID"))
  return {code:"optical_payment_order_invalid",status:409,message:"Optical bill is no longer payable. Verify the original bill and received money before retrying."};
 return {code:"optical_atomic_payment_failed",status:409,message:"Optical stock and payment could not be completed together. No fallback payment was made. Verify the original bill before retrying."};
}

/** Aggregate option lines for the same SKU. Missing/invalid stock fails closed.
 * This snapshot is advisory; the atomic payment RPC remains authoritative.
 */
export function opticalUnavailableProduct(
 items:readonly {product_id:string;quantity:number}[],
 products:readonly {id:string;stock_on_hand_units?:number|null}[]
):string|null {
 const qty=new Map<string,number>();
 const stock=new Map<string,number>();
 for(const p of products){
   const available=p.stock_on_hand_units;
   stock.set(p.id,stock.has(p.id)||typeof available!=="number"||!Number.isSafeInteger(available)||available<0?0:available);
 }
 for(const item of items){
   if(!item.product_id||!Number.isSafeInteger(item.quantity)||item.quantity<=0)return item.product_id||"invalid";
   const total=(qty.get(item.product_id)??0)+item.quantity;
   if(!Number.isSafeInteger(total)||total>(stock.get(item.product_id)??0))return item.product_id;
   qty.set(item.product_id,total);
 }
 return null;
}

/** A stored rejected Optical payment must never be automatically submitted again. */
export function isOpticalPaymentReviewRequired(message:string|null|undefined):boolean{
 return /optical_(?:atomic_payment_failed|payment_stock_unavailable|payment_order_invalid|payment_service_unavailable|payment_idempotency_required)|OPTICAL_PAYMENT_/i.test(message??"");
}
export function opticalPaymentOperatorMessage(message:string,lang:"th"|"lo"|"en"):string{
 const index=lang==="lo"?1:lang==="en"?2:0;
 if(/optical_payment_stock_unavailable|OPTICAL_PAYMENT_INSUFFICIENT_AVAILABLE_STOCK|Optical stock is unavailable/i.test(message))return ["สต๊อกไม่พอ กรุณาตรวจสอบสินค้าและบิลเดิมก่อนรับเงิน ห้ามรับเงินซ้ำ","ສິນຄ້າບໍ່ພໍ ກະລຸນາກວດສອບສິນຄ້າ ແລະ ບິນເດີມ ຫ້າມຮັບເງິນຊ້ຳ","Insufficient stock. Check the original bill and actual stock. Do not collect payment twice."][index];
 if(/optical_payment_order_invalid|OPTICAL_PAYMENT_ORDER_INVALID|Optical bill is no longer payable/i.test(message))return ["บิลเดิมไม่พร้อมชำระ กรุณาตรวจสอบรายการรับเงินก่อนดำเนินการต่อ","ບິນເດີມບໍ່ພ້ອມຊຳລະ ກະລຸນາກວດສອບການຮັບເງິນກ່ອນ","Bill is no longer payable. Verify payment history before continuing."][index];
 if(isOpticalPaymentReviewRequired(message)||/Optical stock and payment could not be completed together/i.test(message))return ["ยังยืนยันผลชำระไม่ได้ กรุณาตรวจสอบบิลเดิมและเงินที่รับแล้ว ห้ามรับเงินซ้ำ","ຍັງຢືນຢັນການຊຳລະບໍ່ໄດ້ ກວດສອບບິນເດີມ ແລະ ເງິນທີ່ຮັບແລ້ວ ຫ້າມຮັບເງິນຊ້ຳ","Payment outcome not verified. Review the original bill and money received. Do not collect twice."][index];
 return message;
}
