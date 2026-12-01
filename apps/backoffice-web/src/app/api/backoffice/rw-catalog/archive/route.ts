import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {validateManagerPin} from "@/lib/pin-approval";
import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
import {rwBranchStockReleaseAllowed} from "@/lib/retail-wholesale/branch-stock-adjustment";
import {parseRwArchiveCommand} from "@/lib/retail-wholesale/stock-toolbar";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const unavailable=()=>nc(fail("RW_ARCHIVE_UNAVAILABLE","Product deletion unavailable.",503));
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  if(process.env.RW_CATALOG_ARCHIVE_ENABLED!=="true"||process.env.RW_CATALOG_ENABLED!=="true"||process.env.RW_LIVE_BRANCH_STOCK_ENABLED!=="true"||process.env.RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED!=="true"||!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED}))return unavailable();
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!a.tenantId||!a.branchId||!a.userId||!["owner","manager"].includes(a.branchRole??"")||await getCustomPosStockUiMode(a.tenantId,{strictWrite:true})!=="retail_wholesale")return nc(fail("RW_FORBIDDEN","Access denied.",403));
  await requirePosApiFeature(a,"stock_management");
  let c;try{const raw=await req.text();if(raw.length>32768)throw Error();c=parseRwArchiveCommand(JSON.parse(raw));}catch{return nc(fail("RW_INVALID_ARCHIVE","Invalid product selection.",422));}
  if(c.branchId!==a.branchId)return nc(fail("RW_BRANCH_SESSION_REQUIRED","Switch to target branch.",403));
  const db=getPrimarySupabaseServiceClient(),common={p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId};
  const actor=await db.rpc("rw_require_live_actor_v1",{...common,p_owner:false});
  if(actor.error)return nc(fail("RW_FORBIDDEN","Access denied.",403));
  const gate=await db.from("rw_live_branch_release").select("stage,catalog_enabled,branch_stock_adjustment_enabled").eq("tenant_id",a.tenantId).eq("branch_id",a.branchId).maybeSingle();
  if(gate.error||!rwBranchStockReleaseAllowed(gate.data))return unavailable();
  const throttle=await db.rpc("rw_branch_stock_pin_limit_v1",common),limit=throttle.data;
  if(throttle.error||typeof limit?.ok!=="boolean"||!Number.isInteger(limit.retry_after_seconds)||limit.retry_after_seconds<0||limit.retry_after_seconds>60||(limit.ok?limit.retry_after_seconds!==0:limit.retry_after_seconds<1))return unavailable();
  if(!limit.ok){const response=nc(fail("RW_STOCK_RATE_LIMIT","Too many verification attempts.",429));response.headers.set("Retry-After",String(limit.retry_after_seconds));return response;}
  const verified=await validateManagerPin("stock_adjustment",c.pin,{tenantId:a.tenantId,branchId:a.branchId});
  if(!verified.approved||!verified.approverUserId||!["owner","manager"].includes(verified.approverRole??""))return nc(fail("RW_STOCK_PIN_REJECTED","Owner or manager PIN required.",403));
  const result=await db.rpc("rw_catalog_archive_v1",{...common,p_products:c.productIds,p_request:c.requestId,p_approver:verified.approverUserId});
  if(result.error){
   const code=result.error.message?.split("\n")[0]??"";
   if(["RW_FORBIDDEN","FORBIDDEN_PROCUREMENT","RW_THB_REQUIRED"].includes(code))return nc(fail("RW_FORBIDDEN","Access denied.",403));
   if(["RW_ARCHIVE_REQUEST_CONFLICT","RW_ARCHIVE_PRODUCT_NOT_FOUND","RW_ARCHIVE_STOCK_REMAINS","RW_ARCHIVE_OPEN_ORDER","RW_ARCHIVE_ORDER_HISTORY","RW_STOCK_MAPPING_REVIEW"].includes(code))return nc(fail(code,"Product deletion rejected.",409));
   if(code==="RW_INVALID_ARCHIVE")return nc(fail(code,"Invalid product selection.",422));
   return unavailable();
  }
  return nc(ok(result.data));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??unavailable());}
}
