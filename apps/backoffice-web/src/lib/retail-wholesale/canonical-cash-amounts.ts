import {quoteRwFiscal,type RwVatPolicy} from "./fiscal-quote";
import {parseLiveRwTax} from "./live-checkout";
/** Canonical amount mapping for the reviewed future VAT writer.
 * Existing live tax policy supports disabled and explicit add_to_bill only.
 * Does not change the writer, grant permission, or post tax. */
export function prepareRwCanonicalCashAmounts(lines:{id:string;grossMinor:number}[],policy:ReturnType<typeof parseLiveRwTax>,expectedMinor:number,receivedMinor:number){
 const vat:RwVatPolicy=policy.vat;
 if(vat.mode==="inclusive")throw new Error("RW_LIVE_TAX_UNSUPPORTED");
 const fiscal=quoteRwFiscal({lines,vat});
 if(!fiscal.checkoutEligible||!Number.isSafeInteger(expectedMinor)||!Number.isSafeInteger(receivedMinor)||expectedMinor!==fiscal.grandTotalMinor||receivedMinor<expectedMinor||receivedMinor>999999999999)throw new Error("RW_LIVE_QUOTE_CONFLICT");
 return {policyId:policy.policyId,policyRevision:policy.revision,fiscal,canonicalSubtotalMinor:fiscal.subtotalMinor,canonicalDiscountMinor:0,canonicalTaxMinor:fiscal.vatMinor,canonicalGrandTotalMinor:fiscal.grandTotalMinor,paidMinor:expectedMinor,changeMinor:receivedMinor-expectedMinor,writeAllowed:false as const};
}
