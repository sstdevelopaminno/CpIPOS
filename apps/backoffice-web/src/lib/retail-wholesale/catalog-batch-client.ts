import {RW_BATCH_PATTERN} from "@/lib/retail-wholesale/catalog-csv";
export type CatalogBatch={batchNo:string;kind:"report"|"template";createdAt:string};
export type CatalogBatchLookup=CatalogBatch&{importedAt:string|null;productIds:string[]};
function parseBatch(v:unknown):CatalogBatch{
 if(!v||typeof v!=="object")throw Error("RW_BATCH_UNAVAILABLE");
 const r=v as Record<string,unknown>;
 if(typeof r.batchNo!=="string"||!RW_BATCH_PATTERN.test(r.batchNo)||(r.kind!=="template"&&r.kind!=="report")||typeof r.createdAt!=="string"||!Number.isFinite(Date.parse(r.createdAt)))throw Error("RW_BATCH_UNAVAILABLE");
 return {batchNo:r.batchNo,kind:r.kind,createdAt:r.createdAt};
}
async function request(path:string,options:RequestInit){
 const res=await fetch(path,{cache:"no-store",...options});
 const body=await res.json().catch(()=>null);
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
