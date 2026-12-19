import {parseLiveRwQuote} from "./live-checkout";
import {parseRwLiveCashIntent} from "./live-cash-contract";
import {rwUuid} from "./canonical-boundary";
import type {MobileCashDraft} from "./mobile-payment-journal";

type QuoteRequest=ReturnType<typeof parseLiveRwQuote>;
function object(x:unknown):Record<string,unknown>{
 if(!x||typeof x!=="object"||Array.isArray(x))throw new Error("invalid quote");
 return x as Record<string,unknown>;
}
function amount(x:unknown){
 if(typeof x!=="number"||!Number.isSafeInteger(x)||x<0||x>999999999999)throw new Error("invalid quote amount");
 return x;
}
function signature(req:QuoteRequest){
 return JSON.stringify({priceMode:req.priceMode,lines:[...req.lines].sort((a,b)=>a.productId.localeCompare(b.productId))});
}
/** A displayed quote is bound to the exact original selection and server-verified shift.
 * Neither a new cart nor a different session can inherit the previous monetary total. */
export function bindMobilePaymentQuote(raw:unknown,input:unknown,shiftId:string|null){
 const req=parseLiveRwQuote(input),x=object(raw),f=object(x.fiscal),vat=object(f.vat);
 if(x.readOnly!==true||x.checkoutEnabled!==false||x.stockReserved!==false||!Array.isArray(x.lines)||x.lines.length!==req.lines.length)
  throw new Error("invalid quote");
 const byId=new Map(req.lines.map(l=>[l.productId,l]));
 const seen=new Set<string>();
 const lines=x.lines.map(value=>{
  const l=object(value),id=rwUuid(l.productId).toLowerCase(),expected=byId.get(id);
  const lineTotalSatang=amount(l.lineTotalSatang);
  if(!expected||seen.has(id)||l.unit!==expected.unit||l.quantity!==expected.quantity||lineTotalSatang===0)throw new Error("quote selection mismatch");
  seen.add(id);return {productId:id,lineTotalSatang};
 });
 const subtotalMinor=amount(f.subtotalMinor),grandTotalMinor=amount(f.grandTotalMinor),discountMinor=amount(f.discountMinor),vatMinor=amount(f.vatMinor);
 if(subtotalMinor!==lines.reduce((n,l)=>n+l.lineTotalSatang,0)||grandTotalMinor===0||discountMinor>subtotalMinor||
    !["disabled","exclusive"].includes(String(vat.mode))||grandTotalMinor!==subtotalMinor-discountMinor+vatMinor||
    (vat.mode==="disabled"&&(vatMinor!==0||vat.rateBps!==0))||f.checkoutEligible!==true)throw new Error("quote totals mismatch");
 const policyId=rwUuid(x.policyId).toLowerCase(),policyRevision=x.policyRevision;
 if(typeof policyRevision!=="string"||policyRevision.length>64||!Number.isFinite(Date.parse(policyRevision)))throw new Error("invalid quote policy");
 return {signature:signature(req),request:req,shiftId:shiftId===null?null:rwUuid(shiftId),policyId,policyRevision,
  fiscal:{subtotalMinor,grandTotalMinor,discountMinor,vatMinor,vatMode:vat.mode}};
}
export type BoundMobileQuote=ReturnType<typeof bindMobilePaymentQuote>;
export function mobileCashDraftFromQuote(q:BoundMobileQuote|null,input:unknown,shiftId:string|null):MobileCashDraft|null{
 try{
  if(!q||!shiftId||q.shiftId!==rwUuid(shiftId)||q.fiscal.vatMode!=="disabled"||q.fiscal.discountMinor!==0||q.fiscal.vatMinor!==0||
   q.signature!==signature(parseLiveRwQuote(input)))return null;
  const draft=parseRwLiveCashIntent({...q.request,policyId:q.policyId,policyRevision:q.policyRevision,expectedMinor:q.fiscal.grandTotalMinor,receivedMinor:q.fiscal.grandTotalMinor,requestId:shiftId});
  return {priceMode:draft.priceMode,lines:draft.lines,policyId:draft.policyId,policyRevision:draft.policyRevision,expectedMinor:draft.expectedMinor};
 }catch{return null;}
}
