import {rwUuid} from "./canonical-boundary";
import type {CartLine,RwPriceMode,Rule} from "./sales-preview";
import type {RwDiscount} from "./fiscal-quote";
const MAX=999999999999;
const invalid=()=>{throw new Error("RW_INVALID_CHECKOUT_REQUEST");};
function record(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("RW_INVALID_CHECKOUT_REQUEST");return v as Record<string,unknown>;}
function exact(v:unknown,keys:string[]){const r=record(v);if(Object.keys(r).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(r,k)))invalid();return r;}
function int(v:unknown,min=0,max=MAX){if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>max)throw new Error("RW_INVALID_CHECKOUT_REQUEST");return v;}
function id(v:unknown){return rwUuid(v).toLowerCase();}
function revision(v:unknown){if(typeof v!=="string"||v.length>64||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(v)||!Number.isFinite(Date.parse(v)))throw new Error("RW_INVALID_REVISION");return v;}
function discount(v:unknown):RwDiscount|null{
 if(v===null)return null;
 const d=record(v);
 if(d.kind==="amount"){exact(d,["kind","minor"]);return {kind:"amount",minor:int(d.minor)};}
 if(d.kind==="percent"){exact(d,["kind","bps"]);return {kind:"percent",bps:int(d.bps,0,10000)};}
 throw new Error("RW_INVALID_DISCOUNT");
}
/** Checkout intent only. No tenant/branch/actor, prices, tax rate, verification
 * status, identity, stock, GL or release flags can be supplied by the browser. */
export function parseRwCheckoutRequest(v:unknown){
 const r=exact(v,["request_id","lines","expected_minor","tender","price_mode","fiscal"]);
 const request_id=id(r.request_id),expected_minor=int(r.expected_minor,1);
 if(r.price_mode!=="retail"&&r.price_mode!=="wholesale")throw new Error("RW_INVALID_PRICE_MODE");
 const price_mode:RwPriceMode=r.price_mode;
 if(!Array.isArray(r.lines)||r.lines.length<1||r.lines.length>100)throw new Error("RW_INVALID_LINES");
 const lines=r.lines.map(x=>{const l=exact(x,["product_id","unit","quantity","revision"]);if(l.unit!=="piece"&&l.unit!=="pack"&&l.unit!=="carton")throw new Error("RW_INVALID_UNIT");return {product_id:id(l.product_id),unit:l.unit,quantity:int(l.quantity,1,999999999),revision:revision(l.revision)};});
 if(new Set(lines.map(l=>l.product_id)).size!==lines.length)invalid();
 const t=exact(r.tender,["cash_minor","transfer_minor","cash_received_minor","evidence_id"]);
 const cash_minor=int(t.cash_minor),transfer_minor=int(t.transfer_minor),cash_received_minor=int(t.cash_received_minor);
 if(cash_minor+transfer_minor!==expected_minor||cash_received_minor<cash_minor||(!cash_minor&&cash_received_minor!==0))throw new Error("RW_INVALID_TENDER");
 const evidence_id=transfer_minor>0?id(t.evidence_id):null;
 if(!transfer_minor&&t.evidence_id!==null)invalid();
 const f=exact(r.fiscal,["policy_id","revision","bill_discount","line_discounts"]);
 const line_discounts:Record<string,RwDiscount>={};
 for(const [k,v] of Object.entries(record(f.line_discounts))){const key=id(k);if(!lines.some(l=>l.product_id===key)||Object.prototype.hasOwnProperty.call(line_discounts,key))invalid();const d=discount(v);if(!d)throw new Error("RW_INVALID_DISCOUNT");line_discounts[key]=d;}
 return {request_id,lines,expected_minor,price_mode,tender:{cash_minor,transfer_minor,cash_received_minor,evidence_id},fiscal:{policy_id:id(f.policy_id),revision:int(f.revision,1,Number.MAX_SAFE_INTEGER),bill_discount:discount(f.bill_discount),line_discounts}};
}
export type RwCheckoutRequest=ReturnType<typeof parseRwCheckoutRequest>;
/** Prepare versioned intent from existing lab cart, without substituting a
 * fresh price revision or inventing a policy. Policy reference is explicit. */
export function buildRwCheckoutIntent(input:{requestId:string;rules:(Rule&{revision?:string})[];cart:CartLine[];priceMode:RwPriceMode;expectedMinor:number;tender:RwCheckoutRequest["tender"];fiscal:RwCheckoutRequest["fiscal"]}){
 return parseRwCheckoutRequest({request_id:input.requestId,lines:input.cart.map(l=>({product_id:l.productId,unit:l.unit,quantity:l.quantity,revision:input.rules.find(r=>r.id===l.productId)?.revision})),expected_minor:input.expectedMinor,tender:input.tender,price_mode:input.priceMode,fiscal:input.fiscal});
}
/** No successful checkout response is accepted by this dormant integration.
 * Network errors, malformed replies, or non-explicit denial are unknown. */
export function classifyRwCheckoutBoundary(status:number,data:unknown){
 if(!data||typeof data!=="object")return "unknown" as const;
 const v=data as {error?:{code?:string};data?:unknown};
 if(status===503&&v.data===null&&v.error?.code==="RW_CHECKOUT_NOT_RELEASED")return "blocked" as const;
 return "unknown" as const;
}
