import {priceMinor} from "./sales-preview";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function rwUuid(v:unknown){if(typeof v!=="string"||!UUID.test(v))throw new Error("RW_INVALID_ID");return v;}
const record=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("RW_INVALID_INPUT");return v as Record<string,unknown>;};
function exact(r:Record<string,unknown>,keys:string[]){if(Object.keys(r).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(r,k)))throw new Error("RW_INVALID_INPUT");}
function count(v:unknown){if(v===null)return null;if(typeof v!=="number"||!Number.isSafeInteger(v)||v<1||v>999999999)throw new Error("RW_INVALID_CONVERSION");return v;}
export function parseRwPriceConfig(v:unknown){
 const r=record(v);exact(r,["productId","revision","wholesaleMinor","minimum","pack","carton"]);
 if(typeof r.revision!=="string"||!Number.isFinite(Date.parse(r.revision)))throw new Error("RW_INVALID_REVISION");
 const minimum=count(r.minimum),pack=count(r.pack),carton=count(r.carton);
 const wholesale=r.wholesaleMinor;
 if(wholesale!==null&&(typeof wholesale!=="number"||!Number.isSafeInteger(wholesale)||wholesale<1||wholesale>99999999999999))throw new Error("RW_INVALID_WHOLESALE");
 if((wholesale===null)!==(minimum===null))throw new Error("RW_WHOLESALE_THRESHOLD_REQUIRED");
 return {productId:rwUuid(r.productId),revision:r.revision,wholesaleMinor:wholesale as number|null,minimum,pack,carton};
}
export function mergeRwPriceConfig(metadata:unknown,retail:unknown,input:ReturnType<typeof parseRwPriceConfig>){
 const p=priceMinor(retail);
 if(p===null||(input.wholesaleMinor!==null&&input.wholesaleMinor>p))throw new Error("RW_INVALID_WHOLESALE");
 const m=metadata&&typeof metadata==="object"&&!Array.isArray(metadata)?{...metadata as Record<string,unknown>}:{};
 return {...m,rw_wholesale_price:input.wholesaleMinor===null?null:input.wholesaleMinor/100,rw_wholesale_min_pieces:input.minimum,rw_pack_pieces:input.pack,rw_carton_pieces:input.carton};
}
// Reserved extensions must never be silently dropped by the legacy canonical
// writer. This does NOT change any existing payload or payment method.
export function hasUnreleasedRwCheckout(v:unknown):boolean{
 if(!v||typeof v!=="object"||Array.isArray(v))return false;
 const r=v as Record<string,unknown>;
 const reserved=(x:unknown)=>!!x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).some(k=>k.startsWith("rw_checkout")||k==="rw_credit_terms"||k==="rw_unit"||k==="rw_price_tier");
 return reserved(r)||["items","payment_lines"].some(key=>Array.isArray(r[key])&&(r[key] as unknown[]).some(reserved));
}
