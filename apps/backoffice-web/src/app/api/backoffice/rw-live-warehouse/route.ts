import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
import {parseRwLiveWarehouseSummary} from "@/lib/retail-wholesale/live-warehouse-summary";
import {parseLiveReconciliation} from "@/lib/retail-wholesale/live-transfer-draft";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
function nc(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
export async function GET(req:Request){
 try{
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(new URL(req.url).search)return nc(fail("RW_INVALID_SCOPE","Use current POS session.",422));
  if(!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED}))return nc(fail("RW_LIVE_DISABLED","Disabled.",503));
  if(!a.tenantId||!a.branchId||!a.userId||a.branchRole!=="owner")return nc(fail("RW_FORBIDDEN","Owner required.",403));
  await requirePosApiFeature(a,"stock_management");
  const db=getPrimarySupabaseServiceClient();
  const r=await db.rpc("rw_live_warehouse_summary_v1",{p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId});
  if(r.error)return nc(fail("RW_WAREHOUSE_UNAVAILABLE","Warehouse not verified.",r.error.message==="FORBIDDEN_PROCUREMENT"||r.error.message==="RW_THB_REQUIRED"?403:503));
  const result=parseRwLiveWarehouseSummary(r.data);
  if(!result)return nc(fail("RW_WAREHOUSE_UNAVAILABLE","Invalid summary.",503));
  if(!result.enrolled)return nc(ok({...result,reconciliation:null}));
  const recon=await db.rpc("rw_live_inventory_reconcile_v1",{p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId});
  return nc(ok({...result,reconciliation:recon.error?null:parseLiveReconciliation(recon.data)}));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_WAREHOUSE_UNAVAILABLE","Warehouse unavailable.",503));}
}
