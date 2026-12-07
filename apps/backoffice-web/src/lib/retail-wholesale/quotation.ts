import {rwUuid} from "./canonical-boundary";
import {parseRwCheckoutRequest} from "./checkout-request";
function exact(v:unknown,keys:string[]):Record<string,unknown>{
 if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))throw new Error("RW_QUOTATION_INVALID");
 return v as Record<string,unknown>;
}
function int(v:unknown,min:number,max:number){if(typeof v!=="number"||!Number.isSafeInteger(v)||v<min||v>max)throw new Error("RW_QUOTATION_INVALID");return v;}
export function parseRwQuotationCreate(v:unknown){
 const x=exact(v,["id","memberId","promotionRevision","priceMode","policyId","policyRevision","validDays","terms","lines"]);
 const id=rwUuid(x.id).toLowerCase(),policyId=rwUuid(x.policyId).toLowerCase();
 const policyRevision=int(x.policyRevision,1,2147483646);
 // Reuse strict line validation, not the checkout tender or amount.
 const validated=parseRwCheckoutRequest({request_id:id,lines:x.lines,expected_minor:1,price_mode:x.priceMode,tender:{cash_minor:1,transfer_minor:0,cash_received_minor:1,evidence_id:null},fiscal:{policy_id:policyId,revision:policyRevision,bill_discount:null,line_discounts:{}}});
 if(typeof x.terms!=="string"||x.terms.length>500)throw new Error("RW_QUOTATION_INVALID");
 return {id,memberId:x.memberId===null?null:rwUuid(x.memberId).toLowerCase(),promotionRevision:int(x.promotionRevision,0,2147483646),priceMode:validated.price_mode,policyId,policyRevision,validDays:int(x.validDays,1,30),terms:x.terms,lines:validated.lines};
}
export function parseRwQuotationConvert(v:unknown){return rwUuid(exact(v,["id"]).id).toLowerCase();}
