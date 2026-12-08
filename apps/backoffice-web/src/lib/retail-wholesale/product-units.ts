export const RW_DEFAULT_PRODUCT_UNITS = ["ชิ้น","ลัง","กล่อง","แพ็ค","ถุง","ขวด","ชุด"] as const;
export function formatRwStockQuantity(quantity:number|null|undefined,unit?:string|null):string {
 if(typeof quantity!=="number"||!Number.isFinite(quantity))return "—";
 const label=typeof unit==="string"?unit.trim():"";
 return label?String(quantity)+" "+label:String(quantity);
}
export function normalizeRwProductUnit(raw:unknown):string|null {
 if(typeof raw!=="string")return null;
 const value=raw.normalize("NFC").trim();
 return value.length>=1&&value.length<=40&&/^[\p{L}\p{M}][\p{L}\p{M}\p{N} ._()/-]*$/u.test(value)?value:null;
}
export function parseRwCsvStockCell(raw:string):{quantity:number|null;unit?:string}|null {
 if(!raw.trim())return {quantity:null};
 const m=/^(\d+(?:\.\d+)?)\s*(.*)$/u.exec(raw.trim());
 if(!m)return null;
 const quantity=Number(m[1]);
 if(!Number.isSafeInteger(quantity)||quantity<0)return null;
 if(!m[2])return {quantity};
 const unit=normalizeRwProductUnit(m[2]);return unit?{quantity,unit}:null;
}
