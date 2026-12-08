import {createHash} from "node:crypto";
import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {parseRwBulkCatalog,RwBulkCatalogError} from "@/lib/retail-wholesale/bulk-catalog-command";
import {ok,fail} from "@/lib/http";

export const dynamic="force-dynamic";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BATCH=/^RWB-[0-9]{12}$/;
const nc=(r:Response)=>{r.headers.set("Cache-Control","private,no-store,max-age=0");return r;};
const error=(code:string,status:number,row=0)=>nc(new Response(JSON.stringify({data:null,error:{code,message:code,row}}),{status,headers:{"Content-Type":"application/json"}}));
function dbError(e:{message?:string;details?:string}){
 const code=e.message?.split("\n")[0]??"";
 const row=/^\d{1,2}$/.test(e.details??"")?Number(e.details):0;
 if(["RW_FORBIDDEN","FORBIDDEN_PROCUREMENT","RW_THB_REQUIRED","RW_LIFECYCLE_NOT_ELIGIBLE","RW_BATCH_SCOPE"].includes(code))return error("RW_FORBIDDEN",403);
 if(code==="RW_BATCH_NOT_FOUND")return error(code,404);
 if(["RW_BATCH_CONFLICT","RW_DUPLICATE_SKU","RW_DUPLICATE_NAME"].includes(code))return error(code,409,row);
 if(["RW_BATCH_INVALID","RW_INVALID_CATALOG","RW_UNIT_UNKNOWN"].includes(code))return error(code,422,row);
 return error(code==="RW_CATALOG_NOT_ENABLED"?code:"RW_BATCH_UNAVAILABLE",503);
}
async function scope(){
 const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
 if(!a.tenantId||!a.branchId||!a.userId||!["owner","manager"].includes(a.branchRole??"")||await getCustomPosStockUiMode(a.tenantId)!=="retail_wholesale")return null;
 await requirePosApiFeature(a,"stock_management");
 return {tenant:a.tenantId,branch:a.branchId,actor:a.userId};
}
function enabled(){return process.env.RW_CATALOG_BATCH_ENABLED==="true"&&process.env.RW_CATALOG_ENABLED==="true";}
function caught(e:unknown){return e instanceof PosGuardError?nc(fail(e.code,"Access denied.",e.status)):nc(featureGateFail(e)??fail("RW_BATCH_UNAVAILABLE","Batch unavailable.",503));}
export async function GET(req:Request){
 try{
  const a=await scope();if(!a)return error("RW_FORBIDDEN",403);if(!enabled())return error("RW_BATCH_UNAVAILABLE",503);
  const q=new URL(req.url).searchParams,n=q.get("batchNo")??"",b=q.get("branchId");
  if([...q.keys()].some(k=>k!=="batchNo"&&k!=="branchId")||q.getAll("batchNo").length!==1||q.getAll("branchId").length!==1||!BATCH.test(n))return error("RW_BATCH_INVALID",422);
  if(b!==a.branch)return error("RW_BRANCH_SESSION_REQUIRED",403);
  const r=await getPrimarySupabaseServiceClient().rpc("rw_catalog_batch_lookup_v1",{t:a.tenant,b:a.branch,a:a.actor,n});
  return r.error?dbError(r.error):nc(ok(r.data));
 }catch(e){return caught(e);}
}
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return error("RW_ORIGIN_FORBIDDEN",403);
  const a=await scope();if(!a)return error("RW_FORBIDDEN",403);if(!enabled())return error("RW_BATCH_UNAVAILABLE",503);
  const raw=await req.text();if(raw.length>100000)return error("RW_BATCH_INVALID",422);
  let x:Record<string,unknown>;try{x=JSON.parse(raw);if(!x||typeof x!=="object"||Array.isArray(x))throw Error();}catch{return error("RW_BATCH_INVALID",422);}
  if(x.branchId!==a.branch)return error("RW_BRANCH_SESSION_REQUIRED",403);
  const db=getPrimarySupabaseServiceClient();
  if(x.action==="issue"){
   if(Object.keys(x).length!==5||typeof x.requestId!=="string"||!UUID.test(x.requestId)||!["report","template"].includes(String(x.kind))||!Array.isArray(x.productIds)||x.productIds.length>1000||x.productIds.some(id=>typeof id!=="string"||!UUID.test(id)))return error("RW_BATCH_INVALID",422);
   const r=await db.rpc("rw_catalog_batch_issue_v1",{t:a.tenant,b:a.branch,a:a.actor,r:x.requestId,k:x.kind,ids:x.productIds});
   return r.error?dbError(r.error):nc(ok(r.data));
  }
  if(x.action==="import"){
   if(process.env.RW_BULK_CATALOG_ENABLED!=="true")return error("RW_CATALOG_NOT_ENABLED",503);
   if(Object.keys(x).length!==4||typeof x.batchNo!=="string"||!BATCH.test(x.batchNo))return error("RW_BATCH_INVALID",422);
   const batch=x.batchNo;let i=0;
   // Stable automatic SKU on retry; the batch registry compares the normalized payload.
   let c;try{c=parseRwBulkCatalog({branchId:x.branchId,rows:x.rows},()=>String(BigInt("0x"+createHash("sha256").update(a.tenant+":"+a.branch+":"+batch+":"+String(++i)).digest("hex").slice(0,12))%100000000000000n).padStart(14,"0"));}
   catch(e){return e instanceof RwBulkCatalogError?error(e.code,422,e.row):error("RW_INVALID_CATALOG",422);}
   const rows=c.rows.map(({sku,name,category,storePrice,onlinePrice,specialPrice,wholesalePrice,recommended,sellUnit})=>({sku,name,category,storePrice,onlinePrice,specialPrice,wholesalePrice,recommended,...(sellUnit?{sellUnit}:{})}));
   const withUnit=rows.some(r=>r.sellUnit);
   if(withUnit&&process.env.RW_PRODUCT_UNITS_ENABLED!=="true")return error("RW_UNIT_UNAVAILABLE",503);
   const r=await db.rpc(withUnit?"rw_catalog_batch_import_with_unit_v1":"rw_catalog_batch_import_v1",{t:a.tenant,b:a.branch,a:a.actor,n:batch,rows});
   return r.error?dbError(r.error):nc(ok(r.data));
  }
  return error("RW_BATCH_INVALID",422);
 }catch(e){return caught(e);}
}
