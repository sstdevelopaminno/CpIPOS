import {RW_BATCH_PATTERN} from "@/lib/retail-wholesale/catalog-csv";
export type CatalogBatch={batchNo:string;kind:"report"|"template";createdAt:string};
export type CatalogBatchLookup=CatalogBatch&{importedAt:string|null;productIds:string[]};
function parseBatch(v:unknown):CatalogBatch{
 if(!v||typeof v!=="object")throw Error("RW_BATCH_UNAVAILABLE");
 const r=v as Record<string,unknown>;
 if(typeof r.batchNo!=="string"||!RW_BATCH_PATTERN.test(r.batchNo)||(r.kind!=="template"&&r.kind!=="report")||typeof r.createdAt!=="string"||!Number.isFinite(Date.parse(r.createdAt)))throw Error("RW_BATCH_UNAVAILABLE");
 return {batchNo:r.batchNo,kind:r.kind,createdAt:r.createdAt};
}
export const RW_BATCH_TIMEOUT_MS=12000;
// Bound the whole operation, including body consumption. Even an uncooperative
// transport cannot keep the UI busy after the deadline; abort the real fetch too.
export async function fetchCatalogJson(path:string,options:RequestInit={}){
 const c=new AbortController(),external=options.signal;
 if(external?.aborted)throw new DOMException("Aborted","AbortError");
 let timer:ReturnType<typeof setTimeout>|undefined;
 let cancel=()=>{};
 const deadline=new Promise<never>((_,reject)=>{
  cancel=()=>{reject(new DOMException("Aborted","AbortError"));c.abort();};
  timer=setTimeout(()=>{reject(Error("RW_BATCH_TIMEOUT"));c.abort();},RW_BATCH_TIMEOUT_MS);
 });
 external?.addEventListener("abort",cancel,{once:true});
 try{
  return await Promise.race([deadline,(async()=>{
   const res=await fetch(path,{cache:"no-store",...options,signal:c.signal});
   const body=await res.json().catch(()=>null);
   return {res,body};
  })()]);
 }finally{
  clearTimeout(timer);external?.removeEventListener("abort",cancel);
 }
}
async function request(path:string,options:RequestInit){
 const {res,body}=await fetchCatalogJson(path,options);
 if(!res.ok||!body?.data||body.error)throw Error(typeof body?.error?.code==="string"?body.error.code:"RW_BATCH_UNAVAILABLE");
 return body.data;
}
export async function issueCatalogBatch(branchId:string,kind:"report"|"template",productIds:string[],requestId:string){
 const data=await request("/api/backoffice/rw-catalog/batches",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"issue",branchId,kind,productIds,requestId})});
 const batch=parseBatch(data);if(batch.kind!==kind)throw Error("RW_BATCH_UNAVAILABLE");return batch;
}
export async function lookupCatalogBatch(branchId:string,batchNo:string,signal?:AbortSignal):Promise<CatalogBatchLookup>{
 const data=await request("/api/backoffice/rw-catalog/batches?"+new URLSearchParams({branchId,batchNo}),{signal});
 const batch=parseBatch(data);
 if(batch.batchNo!==batchNo||!Array.isArray(data.productIds)||data.productIds.length>1000||data.productIds.some((id:unknown)=>typeof id!=="string")||(data.importedAt!==null&&typeof data.importedAt!=="string"))throw Error("RW_BATCH_UNAVAILABLE");
 return {...batch,importedAt:data.importedAt,productIds:data.productIds};
}

export type CatalogMasterLookup=CatalogBatch&{totalRows:number};
export async function lookupCatalogMaster(branchId:string,batchNo:string,signal?:AbortSignal):Promise<CatalogMasterLookup>{
 const data=await request("/api/backoffice/rw-catalog/batches?"+new URLSearchParams({branchId,batchNo,master:"1"}),{signal});
 const batch=parseBatch(data);
 if(batch.batchNo!==batchNo||batch.kind!=="template"||!Number.isSafeInteger(data.totalRows)||data.totalRows<0)throw Error("RW_BATCH_UNAVAILABLE");
 return {...batch,totalRows:data.totalRows};
}

/** Only a rollback from the scoped append writer is definitive for a restored request.
 * Auth/gate failures, mismatched request IDs, malformed responses and 5xx are not proof of non-commit.
 */
export function isDefinitiveMasterAppendRejection(status:number,code:unknown):boolean{
 return status===409&&(code==="RW_DUPLICATE_SKU"||code==="RW_DUPLICATE_NAME");
}
