import {parseRwCatalogCommand,type RwCatalogCommand} from "@/lib/retail-wholesale/catalog-command";
export const MAX_RW_BULK_ROWS=50;
export class RwBulkCatalogError extends Error {
 constructor(public readonly row:number,public readonly code:string){super(code);}
}
export type RwBulkRow={skuMode:"auto"|"manual"|"both";sku:string;name:string;category:string;storePrice:string;onlinePrice:string;specialPrice:string;wholesalePrice:string;recommended:boolean;sellUnit?:string;openingQuantity?:number;openingUnitCost?:string};
export type RwBulkCommand=RwCatalogCommand&{openingQuantity?:number;openingUnitCost?:number};
export function parseRwBulkCatalog(input:unknown,generate:()=>string,allowOpening=false):{branchId:string;rows:RwBulkCommand[]}{
 if(!input||typeof input!=="object"||Array.isArray(input))throw new RwBulkCatalogError(0,"RW_INVALID_CATALOG");
 const r=input as Record<string,unknown>;
 if(Object.keys(r).length!==2||typeof r.branchId!=="string"||!Array.isArray(r.rows)||r.rows.length<1||r.rows.length>MAX_RW_BULK_ROWS)throw new RwBulkCatalogError(0,"RW_INVALID_CATALOG");
 const branchId=r.branchId,seenSku=new Set<string>(),seenName=new Set<string>();
 const rows=r.rows.map((raw:unknown,i:number)=>{
  if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new RwBulkCatalogError(i+1,"RW_INVALID_CATALOG");
  const item=raw as Record<string,unknown>;
  const keys=["skuMode","sku","name","category","storePrice","onlinePrice","specialPrice","wholesalePrice","recommended"];
  if(Object.keys(item).some(k=>k!=="sellUnit"&&!(allowOpening&&(k==="openingQuantity"||k==="openingUnitCost"))&&!keys.includes(k))||keys.some(k=>!(k in item)))throw new RwBulkCatalogError(i+1,"RW_INVALID_CATALOG");
  const {openingQuantity,openingUnitCost,...catalog}=item;
  const hasOpening=Object.hasOwn(item,"openingQuantity")||Object.hasOwn(item,"openingUnitCost");
  if(hasOpening&&(!allowOpening||typeof openingQuantity!=="number"||!Number.isSafeInteger(openingQuantity)||openingQuantity<1||openingQuantity>999999999||typeof openingUnitCost!=="string"||!/^\d{1,10}(?:\.\d{1,2})?$/.test(openingUnitCost)||Number(openingUnitCost)<=0||!item.sellUnit))throw new RwBulkCatalogError(i+1,"RW_INVALID_OPENING_STOCK");
  let parsed:RwCatalogCommand;
  try{parsed=parseRwCatalogCommand({...catalog,action:"create",branchId,productId:null,expectedUpdatedAt:null},generate);}catch{throw new RwBulkCatalogError(i+1,"RW_INVALID_CATALOG");}
  const name=parsed.name.normalize("NFC").toLowerCase();
  if(seenSku.has(parsed.sku))throw new RwBulkCatalogError(i+1,"RW_DUPLICATE_SKU");
  if(seenName.has(name))throw new RwBulkCatalogError(i+1,"RW_DUPLICATE_NAME");
  seenSku.add(parsed.sku);seenName.add(name);
  return {...parsed,...(hasOpening?{openingQuantity:openingQuantity as number,openingUnitCost:Number(openingUnitCost)}:{})};
 });
 return {branchId,rows};
}
