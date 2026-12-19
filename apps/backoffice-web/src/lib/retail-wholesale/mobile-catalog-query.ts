export const MOBILE_CATALOG_PAGE_SIZE=60;
const MAX_OFFSET=100000;
function field(raw:string|null,max:number){
 const value=(raw??"").trim();
 if(value.length>max||/[\x00-\x1f\x7f]/.test(value))throw new Error("mobile_catalog_invalid");
 return value;
}
export function parseMobileCatalogQuery(params:URLSearchParams){
 const keys=[...params.keys()];
 if(keys.some(k=>!["barcode","q","offset"].includes(k))||new Set(keys).size!==keys.length)throw new Error("mobile_catalog_invalid");
 const barcode=field(params.get("barcode"),128);
 if(params.has("barcode")){
  if(!barcode||params.has("q")||params.has("offset"))throw new Error("mobile_catalog_invalid");
  return {kind:"barcode" as const,barcode};
 }
 const q=field(params.get("q"),100),raw=params.get("offset")??"0";
 if(!/^\d{1,6}$/.test(raw))throw new Error("mobile_catalog_invalid");
 const offset=Number(raw);
 if(offset>MAX_OFFSET||offset%MOBILE_CATALOG_PAGE_SIZE!==0)throw new Error("mobile_catalog_invalid");
 return {kind:"page" as const,offset,q,pattern:q?"%"+q.replace(/[\\%_]/g,c=>"\\"+c)+"%":null};
}
export function mobileCatalogPage<T>(query:ReturnType<typeof parseMobileCatalogQuery>,rows:T[]){
 if(query.kind==="barcode"){
  if(rows.length>1)throw new Error("mobile_catalog_barcode_ambiguous");
  return {rows,nextOffset:null};
 }
 if(rows.length>MOBILE_CATALOG_PAGE_SIZE+1)throw new Error("mobile_catalog_invalid");
 return {rows:rows.slice(0,MOBILE_CATALOG_PAGE_SIZE),nextOffset:rows.length>MOBILE_CATALOG_PAGE_SIZE&&query.offset+MOBILE_CATALOG_PAGE_SIZE<=MAX_OFFSET?query.offset+MOBILE_CATALOG_PAGE_SIZE:null};
}
