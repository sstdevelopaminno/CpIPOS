import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwLiveReadinessAllowed,parseRwLiveReadiness} from "@/lib/retail-wholesale/live-readiness-policy";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
function nc(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
// GET only, no caller-provided scope, no writes or activation.
export async function GET(req:Request){
 try{
  const auth=await getPosApiAuthContext({requiredPermissions:["sale:create","inventory:view"]});
  if(new URL(req.url).search)return nc(fail("RW_INVALID_SCOPE","Scope is derived from POS session.",422));
  if(!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED}))return nc(fail("RW_LIVE_READINESS_DISABLED","Readiness is disabled.",503));
  if(!auth.tenantId||!auth.branchId||!auth.userId||(auth.branchRole!=="owner"&&auth.branchRole!=="manager"))return nc(fail("RW_FORBIDDEN","Access denied.",403));
  await requirePosApiFeature(auth,"stock_management");
  const db=getPrimarySupabaseServiceClient();
  const r=await db.rpc("rw_live_readiness_v1",{p_tenant:auth.tenantId,p_branch:auth.branchId,p_actor:auth.userId});
  if(r.error)return nc(fail("RW_READINESS_UNAVAILABLE","Readiness could not be verified.",r.error.message==="FORBIDDEN_PROCUREMENT"||r.error.message==="RW_THB_REQUIRED"?403:503));
  const result=parseRwLiveReadiness(r.data);
  if(!result)return nc(fail("RW_READINESS_UNAVAILABLE","Readiness contract mismatch.",503));
  return nc(ok(result));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"POS access denied.",e.status));return nc(featureGateFail(e)??fail("RW_READINESS_UNAVAILABLE","Readiness unavailable.",503));}
}
