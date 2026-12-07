import {findRwProductSku,type RwMasterRule} from "./product-master-pricing";
import {quoteCart,type CartLine,type RwPriceMode,type Unit} from "./sales-preview";
/** One SKU represents one base piece. Preserve the chosen selling unit;
 * mixed-unit lines for a product are rejected rather than silently converted. */
export function addRwSaleUnit(rules:RwMasterRule[],cart:CartLine[],productId:string,unit:Unit,quantity:number,mode:RwPriceMode):CartLine[]{
 if(!Number.isSafeInteger(quantity)||quantity<1||quantity>999999999)throw new Error("RW_INVALID_QUANTITY");
 const old=cart.find(l=>l.productId===productId);
 if(old&&old.unit!==unit)throw new Error("RW_MIXED_SALE_UNIT");
 const combined=(old?.quantity??0)+quantity;
 if(combined>999999999)throw new Error("RW_INVALID_QUANTITY");
 const next=old?cart.map(l=>l.productId===productId?{...l,quantity:combined}:l):[...cart,{productId,unit,quantity}];
 const quote=quoteCart(rules,next,mode);
 if(quote.totalMinor>999999999999||quote.lines.some(l=>l.baseQuantity>999999999))throw new Error("RW_INVALID_QUANTITY");
 return next;
}
export function scanRwSaleSku(rules:RwMasterRule[],cart:CartLine[],sku:string,mode:RwPriceMode){
 const product=findRwProductSku(rules,sku);
 return addRwSaleUnit(rules,cart,product.id,"piece",1,mode);
}
