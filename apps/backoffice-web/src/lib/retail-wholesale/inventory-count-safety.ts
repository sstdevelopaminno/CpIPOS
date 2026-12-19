// Inventory counts are integer pieces. Never strip punctuation or coerce
// 1.5, -2, 1e3 or 1,000 into a different quantity.
export function parseInventoryPieceCount(raw:string):number|null{
 if(!/^\d{1,9}$/.test(raw))return null;
 const n=Number(raw);return Number.isSafeInteger(n)&&n>0&&n<=999999999?n:null;
}
export function validInventoryMovement(data:unknown,command:{productId:string;delta:number}):boolean{
 if(!data||typeof data!=="object")return false;
 const v=data as Record<string,unknown>,before=v.quantityBefore,after=v.quantityAfter;
 return v.productId===command.productId&&typeof v.movementId==="string"&&/^[0-9a-f-]{36}$/i.test(v.movementId)&&typeof before==="number"&&typeof after==="number"&&Number.isSafeInteger(before)&&Number.isSafeInteger(after)&&before>=0&&after>=0&&after<=999999999&&after-before===command.delta&&typeof v.duplicateRequest==="boolean";
}
