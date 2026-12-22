import {catalogTargetAllowed} from "@/lib/retail-wholesale/catalog-branch-scope";
import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {normalizeRwProductUnit} from "@/lib/retail-wholesale/product-units";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!a.tenantId||!a.branchId||!a.userId||!["owner","manager"].includes(a.branchRole??"")||await getCustomPosStockUiMode(a.tenantId)!=="retail_wholesale")return nc(fail("RW_FORBIDDEN","Access denied.",403));
  await requirePosApiFeature(a,"stock_management");
  if(process.env.RW_CATALOG_ENABLED!=="true"||process.env.RW_PRODUCT_UNITS_ENABLED!=="true")return nc(fail("RW_UNIT_UNAVAILABLE","Product units are not enabled.",503));
  const raw=await req.text();if(raw.length>2048)return nc(fail("RW_INVALID_UNIT","Invalid unit.",422));
  let x:Record<string,unknown>;try{x=JSON.parse(raw);if(!x||typeof x!=="object"||Array.isArray(x)||Object.keys(x).some(k=>!["branchId","action","oldName","newName"].includes(k)))throw Error();}catch{return nc(fail("RW_INVALID_UNIT","Invalid unit.",422));}
  if(typeof x.branchId!=="string"||!await catalogTargetAllowed(a,x.branchId))return nc(fail("RW_BRANCH_SESSION_REQUIRED","Switch to the target branch session.",403));
  const op=x.action,oldName=normalizeRwProductUnit(x.oldName),newName=normalizeRwProductUnit(x.newName);
  if(typeof op!=="string"||!["create","rename","delete"].includes(op)||(op!=="create"&&!oldName)||(op!=="delete"&&!newName))return nc(fail("RW_INVALID_UNIT","Invalid unit.",422));
  if(x.branchId!==a.branchId&&op!=="create")return nc(fail("RW_BRANCH_SESSION_REQUIRED","Switch to the target branch for existing unit changes.",403));
  const r=await getPrimarySupabaseServiceClient().rpc("rw_product_units_manage_v1",{t:a.tenantId,b:x.branchId,a:a.userId,op,old_name:oldName,new_name:newName});
  if(r.error){const code=r.error.message?.split("\n")[0]??"";return nc(fail(["RW_UNIT_IN_USE","RW_UNIT_DUPLICATE","RW_UNIT_BUILTIN","RW_UNIT_UNKNOWN","RW_INVALID_UNIT"].includes(code)?code:"RW_UNIT_UNAVAILABLE","Unable to change product unit.",["RW_UNIT_IN_USE","RW_UNIT_DUPLICATE","RW_UNIT_BUILTIN"].includes(code)?409:code==="RW_UNIT_UNKNOWN"||code==="RW_INVALID_UNIT"?422:503));}
  return nc(ok(r.data));
 }catch(e){return e instanceof PosGuardError?nc(fail(e.code,"Access denied.",e.status)):nc(featureGateFail(e)??fail("RW_UNIT_UNAVAILABLE","Product units unavailable.",503));}
}
