import {rwCatalogProductMatches} from "@/lib/retail-wholesale/catalog-access";
type Searchable={id:string;sku:string|null;name:string;is_active:boolean};
const normalize=(value:string)=>value.normalize("NFKC").trim().toUpperCase();
export function rwStockSearch<T extends Searchable>(products:readonly T[],query:string):{exact:T|null;items:T[]}{
 const key=normalize(query);
 if(!key)return {exact:null,items:[]};
 const active=products.filter(p=>p.is_active);
 const exact=active.filter(p=>p.sku!=null&&normalize(p.sku)===key);
 const items=active.filter(p=>rwCatalogProductMatches(p,key,"all"));
 return {exact:exact.length===1?exact[0]:null,items:exact.length?exact.slice(0,30):items.slice(0,30)};
}
export const MAX_RW_ARCHIVE_PRODUCTS=500;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function parseRwArchiveCommand(value:unknown){
 const invalid=():never=>{throw Error("RW_INVALID_ARCHIVE");};
 if(!value||typeof value!=="object"||Array.isArray(value))return invalid();
 const x=value as Record<string,unknown>;
 const keys=["branchId","productIds","requestId","pin"];
 if(Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))return invalid();
 if(typeof x.branchId!=="string"||!uuid.test(x.branchId)||typeof x.requestId!=="string"||!uuid.test(x.requestId)||typeof x.pin!=="string"||x.pin.trim().length<4||x.pin.trim().length>64||!Array.isArray(x.productIds)||x.productIds.length<1||x.productIds.length>MAX_RW_ARCHIVE_PRODUCTS)return invalid();
 const ids:string[]=[];
 for(const id of x.productIds){if(typeof id!=="string"||!uuid.test(id))return invalid();ids.push(id.toLowerCase());}
 if(new Set(ids).size!==ids.length)return invalid();
 return {branchId:x.branchId.toLowerCase(),productIds:ids.sort(),requestId:x.requestId.toLowerCase(),pin:x.pin.trim()};
}

export function parseRwReferenceCost(input:unknown){
 const invalid=():never=>{throw Error("RW_INVALID_REFERENCE_COST");};
 if(!input||typeof input!=="object"||Array.isArray(input))return invalid();
 const x=input as Record<string,unknown>,keys=["branchId","productId","requestId","expectedUpdatedAt","cost"];
 if(Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))return invalid();
 const {branchId,productId,requestId,expectedUpdatedAt,cost}=x;
 if(typeof branchId!=="string"||!uuid.test(branchId)||typeof productId!=="string"||!uuid.test(productId)||typeof requestId!=="string"||!uuid.test(requestId)||typeof expectedUpdatedAt!=="string"||expectedUpdatedAt.length>64||!Number.isFinite(Date.parse(expectedUpdatedAt))||typeof cost!=="string"||!/^\d{1,10}(?:\.\d{1,2})?$/.test(cost))return invalid();
 return {branchId,productId,requestId,expectedUpdatedAt,cost:Number(cost)};
}
