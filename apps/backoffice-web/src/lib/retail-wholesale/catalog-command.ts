import {isValidProductSku,normalizeProductSku,selectedProductSku,type ProductSkuMode} from "@/lib/product-sku";
import {normalizeRwProductUnit} from "@/lib/retail-wholesale/product-units";
import {parseRetailPriceSetting} from "@/lib/retail-wholesale/stock-display";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type RwCatalogCommand={action:"create"|"edit";branchId:string;productId:string|null;expectedUpdatedAt:string|null;sku:string;name:string;category:string;storePrice:number;onlinePrice:number|null;specialPrice:number|null;wholesalePrice:number|null;recommended:boolean;sellUnit?:string;skuEdit?:true;referenceCost?:number};
export function parseRwCatalogCommand(input:unknown,generate:()=>string):RwCatalogCommand {
 const invalid=()=>{throw new Error("RW_INVALID_CATALOG");};
 if(!input||typeof input!=="object"||Array.isArray(input))return invalid();
 const r=input as Record<string,unknown>;
 const keys=["action","branchId","productId","expectedUpdatedAt","skuMode","sku","name","category","storePrice","onlinePrice","specialPrice","wholesalePrice","recommended"];
 if(Object.keys(r).some(k=>k!=="sellUnit"&&k!=="skuEdit"&&k!=="referenceCost"&&!keys.includes(k))||keys.some(k=>!(k in r)))return invalid();
 const {action,branchId,productId,expectedUpdatedAt,skuMode}=r;
 if((action!=="create"&&action!=="edit")||typeof branchId!=="string"||!uuid.test(branchId))return invalid();
 if(action==="create"?(productId!==null||expectedUpdatedAt!==null):(typeof productId!=="string"||!uuid.test(productId)||typeof expectedUpdatedAt!=="string"||!Number.isFinite(Date.parse(expectedUpdatedAt))||skuMode!=="manual"))return invalid();
 if("skuEdit" in r&&(action!=="edit"||r.skuEdit!==true))return invalid();
 if(skuMode!=="auto"&&skuMode!=="manual"&&skuMode!=="both")return invalid();
 if(typeof r.sku!=="string"||typeof r.name!=="string"||typeof r.category!=="string"||typeof r.recommended!=="boolean")return invalid();
 const sellUnit="sellUnit" in r?normalizeRwProductUnit(r.sellUnit):undefined;
 if(sellUnit===null)return invalid();
 const sku=selectedProductSku({mode:skuMode as ProductSkuMode,sku:r.sku},generate);
 const name=r.name.trim(),category=r.category.trim();
 if(!sku||!isValidProductSku(normalizeProductSku(sku))||!name||name.length>120||!category||category.length>80)return invalid();
 const referenceCost="referenceCost" in r?r.referenceCost:undefined;
 if(referenceCost!==undefined&&(typeof referenceCost!=="string"||!/^\d{1,10}(?:\.\d{1,2})?$/.test(referenceCost)))return invalid();
 const store=parseRetailPriceSetting(r.storePrice),online=parseRetailPriceSetting(r.onlinePrice),special=parseRetailPriceSetting(r.specialPrice),wholesale=parseRetailPriceSetting(r.wholesalePrice);
 if(!store.ok||store.value===null||!online.ok||!special.ok||!wholesale.ok)return invalid();
 return {action,branchId,productId:typeof productId==="string"?productId:null,expectedUpdatedAt:typeof expectedUpdatedAt==="string"?expectedUpdatedAt:null,sku,name,category,storePrice:store.value,onlinePrice:online.value,specialPrice:special.value,wholesalePrice:wholesale.value,recommended:r.recommended,...(sellUnit?{sellUnit}:{}),...(r.skuEdit===true?{skuEdit:true as const}:{}),...(referenceCost!==undefined?{referenceCost:Number(referenceCost)}:{})};
}
