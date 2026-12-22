import {catalogTargetAllowed} from "@/lib/retail-wholesale/catalog-branch-scope";
import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
import {parseRwReferenceCost} from "@/lib/retail-wholesale/stock-toolbar";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const unavailable=()=>nc(fail("RW_COST_UNAVAILABLE","Reference cost unavailable.",503));
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  if(process.env.RW_REFERENCE_COST_ENABLED!=="true"||process.env.RW_CATALOG_ENABLED!=="true"||!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED}))return unavailable();
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!a.tenantId||!a.branchId||!a.userId||!["owner","manager"].includes(a.branchRole??"")||await getCustomPosStockUiMode(a.tenantId,{strictWrite:true})!=="retail_wholesale")return nc(fail("RW_FORBIDDEN","Access denied.",403));
  await requirePosApiFeature(a,"stock_management");
  let c;try{const raw=await req.text();if(raw.length>8192)throw Error();c=parseRwReferenceCost(JSON.parse(raw));}catch{return nc(fail("RW_INVALID_REFERENCE_COST","Invalid cost.",422));}
  if(!await catalogTargetAllowed(a,c.branchId))return nc(fail("RW_BRANCH_SESSION_REQUIRED","Switch to target branch.",403));
  const db=getPrimarySupabaseServiceClient(),common={p_tenant:a.tenantId,p_branch:c.branchId,p_actor:a.userId};
  const actor=c.branchId===a.branchId?await db.rpc("rw_require_live_actor_v1",{...common,p_owner:false}):await db.rpc("rw_catalog_actor_v1",common);if(actor.error)return nc(fail("RW_FORBIDDEN","Access denied.",403));
  const gate=await db.from("rw_live_branch_release").select("stage,catalog_enabled").eq("tenant_id",a.tenantId).eq("branch_id",c.branchId).maybeSingle();
  if(gate.error||gate.data?.stage!=="readiness"||gate.data.catalog_enabled!==true)return unavailable();
  const result=await db.rpc("rw_reference_cost_set_v1",{...common,p_product:c.productId,p_request:c.requestId,p_expected_updated_at:c.expectedUpdatedAt,p_cost:c.cost});
  if(result.error){const code=result.error.message?.split("\n")[0]??"";
   if(["RW_FORBIDDEN","FORBIDDEN_PROCUREMENT","RW_THB_REQUIRED"].includes(code))return nc(fail("RW_FORBIDDEN","Access denied.",403));
   if(["RW_COST_PRODUCT_CONFLICT","RW_COST_REQUEST_CONFLICT"].includes(code))return nc(fail(code,"Reload product and verify the previous request.",409));
   if(code==="RW_INVALID_REFERENCE_COST")return nc(fail(code,"Invalid cost.",422));
   return unavailable();
  }
  return nc(ok(result.data));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??unavailable());}
}
