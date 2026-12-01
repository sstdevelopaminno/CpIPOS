import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {validateManagerPin} from "@/lib/pin-approval";
import {enforceRateLimit} from "@/lib/server/rate-limit";
import {parseRwBranchStockAdjustment,rwBranchStockEnvironmentAllowed,rwBranchStockReleaseAllowed} from "@/lib/retail-wholesale/branch-stock-adjustment";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const disabled=()=>nc(fail("RW_BRANCH_STOCK_NOT_ENABLED","Branch stock adjustment is not enabled.",503));
const conflicts=new Set(["RW_STOCK_REQUEST_CONFLICT","RW_STOCK_PRODUCT_NOT_FOUND","RW_STOCK_MAPPING_REVIEW","RW_STOCK_VALUATION_REVIEW","RW_INSUFFICIENT_STOCK","RW_OPENING_BALANCE_NOT_ALLOWED"]);
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  if(!rwBranchStockEnvironmentAllowed({
   VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,
   RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED,RW_CATALOG_ENABLED:process.env.RW_CATALOG_ENABLED,
   RW_LIVE_BRANCH_STOCK_ENABLED:process.env.RW_LIVE_BRANCH_STOCK_ENABLED,RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED:process.env.RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED,RATE_LIMIT_BACKEND:process.env.RATE_LIMIT_BACKEND,
   rateLimitConfigured:!!(process.env.UPSTASH_REDIS_REST_URL?.trim()&&process.env.UPSTASH_REDIS_REST_TOKEN?.trim())
  }))return disabled();
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!a.tenantId||!a.branchId||!a.userId||!["owner","manager"].includes(a.branchRole??"")||await getCustomPosStockUiMode(a.tenantId)!=="retail_wholesale")return nc(fail("RW_FORBIDDEN","Access denied.",403));
  await requirePosApiFeature(a,"stock_management");
  let c;try{const raw=await req.text();if(raw.length>8192)throw Error();c=parseRwBranchStockAdjustment(JSON.parse(raw));}catch{return nc(fail("RW_INVALID_STOCK_ADJUSTMENT","Invalid stock adjustment.",422));}
  if(c.branchId!==a.branchId)return nc(fail("RW_BRANCH_SESSION_REQUIRED","Switch to the target branch session.",403));
  const db=getPrimarySupabaseServiceClient(),common={p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId};
  const actor=await db.rpc("rw_require_live_actor_v1",{...common,p_owner:false});
  if(actor.error)return nc(fail("RW_FORBIDDEN","Access denied.",403));
  const gate=await db.from("rw_live_branch_release").select("stage,catalog_enabled,branch_stock_adjustment_enabled").eq("tenant_id",a.tenantId).eq("branch_id",a.branchId).maybeSingle();
  if(gate.error||!rwBranchStockReleaseAllowed(gate.data))return disabled();
  // Explicit RW-only database throttle; never fall back to process memory or another backend.
  if(process.env.RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED==="true"){
   const throttle=await db.rpc("rw_branch_stock_pin_limit_v1",common);
   const limit=throttle.data;
   if(throttle.error||typeof limit?.ok!=="boolean"||!Number.isInteger(limit.retry_after_seconds)||limit.retry_after_seconds<0||limit.retry_after_seconds>60||(limit.ok?limit.retry_after_seconds!==0:limit.retry_after_seconds<1))return nc(fail("RW_STOCK_PIN_UNAVAILABLE","PIN verification unavailable.",503));
   if(!limit.ok){const response=nc(fail("RW_STOCK_RATE_LIMIT","Too many verification attempts.",429));response.headers.set("Retry-After",String(limit.retry_after_seconds));return response;}
  }else{
   const limit=await enforceRateLimit({namespace:"rw-live-branch-stock-pin",key:a.tenantId+":"+a.branchId,max:10,windowMs:60000,failClosedOnBackendError:true});
   if(limit.source!=="upstash")return nc(fail("RW_STOCK_PIN_UNAVAILABLE","PIN verification unavailable.",503));
   if(!limit.ok){const response=nc(fail("RW_STOCK_RATE_LIMIT","Too many verification attempts.",429));response.headers.set("Retry-After",String(limit.retryAfterSeconds));return response;}
  }
  const verified=await validateManagerPin("stock_adjustment",c.pin,{tenantId:a.tenantId,branchId:a.branchId});
  if(!verified.approved||!verified.approverUserId||!["owner","manager"].includes(verified.approverRole??""))return nc(fail("RW_STOCK_PIN_REJECTED","Owner or manager PIN required.",403));
  const result=await db.rpc("rw_live_branch_stock_adjust_v1",{...common,p_product:c.productId,p_request:c.requestId,p_approver:verified.approverUserId,p_kind:c.kind,p_delta:c.delta,p_opening_unit_cost:c.openingUnitCost,p_reason:c.reason,p_evidence:c.evidence});
  if(result.error){
   const code=result.error.message?.split("\n")[0]??"";
   if(["RW_FORBIDDEN","FORBIDDEN_PROCUREMENT","RW_THB_REQUIRED"].includes(code))return nc(fail("RW_FORBIDDEN","Access denied.",403));
   if(code==="RW_BRANCH_STOCK_NOT_ENABLED")return disabled();
   if(code==="RW_INVALID_STOCK_ADJUSTMENT")return nc(fail(code,"Invalid stock adjustment.",422));
   if(conflicts.has(code))return nc(fail(code,"Stock adjustment rejected.",409));
   return nc(fail("RW_STOCK_UNAVAILABLE","Stock adjustment unavailable.",503));
  }
  return nc(ok(result.data));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_STOCK_UNAVAILABLE","Stock adjustment unavailable.",503));}
}
