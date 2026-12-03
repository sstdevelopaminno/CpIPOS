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
 return {code:"optical_atomic_payment_failed",status:409,message:"Optical stock and payment could not be completed together. No fallback payment was made. Verify the original bill before retrying."};
}
