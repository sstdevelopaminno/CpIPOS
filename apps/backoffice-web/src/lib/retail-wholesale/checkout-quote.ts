import {quoteCart,type Rule} from "./sales-preview";
import {quoteRwFiscal,type RwVatPolicy} from "./fiscal-quote";
import {parseRwCheckoutRequest} from "./checkout-request";
export type RwQuotePolicy={id:string;revision:number;tenantId:string;branchId:string|null;vat:RwVatPolicy;maxDiscountBps:number};
export type RwQuoteRule=Rule&{revision:string};
/** Read-only estimate using server-resolved inputs. Never a stock reservation,
 * payment authorization, signed quote or canonical committed snapshot. */
export function quoteRwCheckoutReadOnly(input:unknown,scope:{tenantId:string;branchId:string},rules:RwQuoteRule[],policy:RwQuotePolicy){
 const req=parseRwCheckoutRequest(input);
 if(policy.tenantId!==scope.tenantId||(policy.branchId!==null&&policy.branchId!==scope.branchId)||policy.id!==req.fiscal.policy_id||policy.revision!==req.fiscal.revision||!Number.isSafeInteger(policy.maxDiscountBps)||policy.maxDiscountBps<0||policy.maxDiscountBps>10000)throw new Error("RW_FISCAL_POLICY_CONFLICT");
 if(new Set(rules.map(r=>r.id)).size!==rules.length||req.lines.some(l=>rules.find(r=>r.id===l.product_id)?.revision!==l.revision))throw new Error("RW_CATALOG_CONFLICT");
 const cart=quoteCart(rules,req.lines.map(l=>({productId:l.product_id,unit:l.unit as "piece"|"pack"|"carton",quantity:l.quantity})),req.price_mode);
 if(cart.lines.some(l=>l.baseQuantity>999999999))throw new Error("RW_QUANTITY_OVERFLOW");
 const fiscal=quoteRwFiscal({lines:cart.lines.map(l=>({id:l.productId,grossMinor:l.lineTotalSatang,discount:req.fiscal.line_discounts[l.productId]})),billDiscount:req.fiscal.bill_discount??undefined,vat:policy.vat});
 if(BigInt(fiscal.discountMinor)*10000n>BigInt(fiscal.subtotalMinor)*BigInt(policy.maxDiscountBps)||!fiscal.checkoutEligible)throw new Error("RW_DISCOUNT_LIMIT");
 return {requestId:req.request_id,fiscal,expectedMatches:req.expected_minor===fiscal.grandTotalMinor,readOnly:true,checkoutEnabled:false,stockReserved:false,providerVerified:false,synthetic:true};
}
