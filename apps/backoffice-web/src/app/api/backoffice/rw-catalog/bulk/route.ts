import {catalogTargetAllowed} from "@/lib/retail-wholesale/catalog-branch-scope";
import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {parseRwBulkCatalog,RwBulkCatalogError} from "@/lib/retail-wholesale/bulk-catalog-command";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private,no-store,max-age=0");return r;};
const rowError=(code:string,row:number,status:number)=>nc(new Response(JSON.stringify({data:null,error:{code,message:code,row}}),{status,headers:{"Content-Type":"application/json"}}));
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!a.tenantId||!a.branchId||!a.userId||!["owner","manager"].includes(a.branchRole??"")||await getCustomPosStockUiMode(a.tenantId)!=="retail_wholesale")return nc(fail("RW_FORBIDDEN","CUSTOM RW owner or manager required.",403));
  await requirePosApiFeature(a,"stock_management");
  if(process.env.RW_CATALOG_ENABLED!=="true"||process.env.RW_BULK_CATALOG_ENABLED!=="true")return nc(fail("RW_CATALOG_NOT_ENABLED","Bulk catalog not enabled.",503));
  let c;try{const raw=await req.text();if(raw.length>65536)throw Error();c=parseRwBulkCatalog(JSON.parse(raw),()=>String(crypto.getRandomValues(new Uint8Array(6)).reduce((n,b)=>n*256+b,0)%100000000000000).padStart(14,"0"));}catch(e){return e instanceof RwBulkCatalogError?rowError(e.code,e.row,422):rowError("RW_INVALID_CATALOG",0,422);}
  if(!await catalogTargetAllowed(a,c.branchId))return nc(fail("RW_BRANCH_SESSION_REQUIRED","Switch to the target branch session first.",403));
  const rows=c.rows.map(({sku,name,category,storePrice,onlinePrice,specialPrice,wholesalePrice,recommended,sellUnit})=>({sku,name,category,storePrice,onlinePrice,specialPrice,wholesalePrice,recommended,...(sellUnit?{sellUnit}:{})}));
  const withUnit=rows.some(r=>r.sellUnit);
  if(withUnit&&process.env.RW_PRODUCT_UNITS_ENABLED!=="true")return rowError("RW_UNIT_UNAVAILABLE",0,503);
  const r=await getPrimarySupabaseServiceClient().rpc(withUnit?"rw_bulk_catalog_save_with_unit_v1":"rw_bulk_catalog_save_v1",{p_tenant:a.tenantId,p_branch:c.branchId,p_actor:a.userId,p_rows:rows});
  if(r.error){
   const code=r.error.message?.split("\n")[0]??"";
   const row=/^\d{1,2}$/.test(r.error.details??"")?Number(r.error.details):0;
   if(["RW_FORBIDDEN","FORBIDDEN_PROCUREMENT","RW_THB_REQUIRED","RW_LIFECYCLE_NOT_ELIGIBLE"].includes(code))return rowError("RW_FORBIDDEN",row,403);
   if(["RW_DUPLICATE_SKU","RW_DUPLICATE_NAME"].includes(code))return rowError(code,row,409);
   if(code==="RW_INVALID_CATALOG"||code==="RW_UNIT_UNKNOWN")return rowError(code,row,422);
   if(code==="RW_CATALOG_NOT_ENABLED")return rowError(code,row,503);
   return rowError("RW_CATALOG_UNAVAILABLE",row,503);
  }
  return nc(ok(r.data));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_CATALOG_UNAVAILABLE","Bulk catalog unavailable.",503));}
}
