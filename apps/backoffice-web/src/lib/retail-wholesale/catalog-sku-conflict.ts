import {normalizeProductSku} from "@/lib/product-sku";

export type SkuConflictRow={id:string;sku:string|null;name:string;is_active:boolean;deleted_at:string|null};
export function isSkuConflictCandidate(error:{code?:string|null;message?:string|null}){
 return error.code==="23505" || error.message?.split("\n")[0]==="RW_DUPLICATE_SKU";
}
export function classifySkuConflict(sku:string,productId:string|null,rows:readonly SkuConflictRow[],lookupFailed=false){
 const submittedSku=normalizeProductSku(sku);
 if(lookupFailed)return {code:"RW_CATALOG_UNAVAILABLE" as const,submittedSku,existingProduct:null};
 const match=rows.find(row=>row.id!==productId&&typeof row.sku==="string"&&row.sku.toUpperCase()===submittedSku);
 if(!match)return {code:"RW_SKU_CONFLICT_UNVERIFIED" as const,submittedSku,existingProduct:null};
 return {code:"RW_DUPLICATE_SKU" as const,submittedSku,existingProduct:{sku:match.sku,name:match.name,active:match.is_active&&!match.deleted_at}};
}
// Valid SKU permits underscore, which is a wildcard in ILIKE. Escape it.
export function exactSkuLikePattern(sku:string){return sku.replaceAll("_","\\_");}
