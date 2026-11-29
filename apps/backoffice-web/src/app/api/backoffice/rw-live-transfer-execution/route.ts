import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
import {parseLiveTransferExecution,rwTransferExecutionRoleAllowed} from "@/lib/retail-wholesale/live-transfer-execution";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
function nc(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
const disabled=()=>nc(fail("RW_TRANSFER_EXECUTION_DISABLED","Transfer execution disabled.",503));
const conflicts=new Set(["REQUEST_CONFLICT","TRANSFER_NOT_FOUND","INVALID_TRANSITION","SEPARATE_APPROVER_REQUIRED","EMPTY_TRANSFER","APPROVAL_REQUIRED","INVALID_LOCATION","INVALID_LINE_STATE","INVALID_DESTINATION_MAPPING","INSUFFICIENT_WAREHOUSE_STOCK","LINE_NOT_FOUND","OVER_RECEIPT","PRODUCT_NOT_FOUND","INGREDIENT_NOT_FOUND","AMBIGUOUS_STOCK_MAPPING","UNSUPPORTED_BRANCH_VALUATION","RW_BRANCH_VALUATION_PRECISION","RW_TRANSFER_MOVEMENT_INVALID","RW_TRANSFER_MOVEMENT_UNVERIFIED","INVALID_COMMAND"]);
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  if(!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED})||process.env.RW_LIVE_TRANSFER_DRAFT_ENABLED!=="true"||process.env.RW_LIVE_TRANSFER_EXECUTION_ENABLED!=="true")return disabled();
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!a.tenantId||!a.branchId||!a.userId||(a.branchRole!=="owner"&&a.branchRole!=="manager"))return nc(fail("RW_FORBIDDEN","Access denied.",403));
  await requirePosApiFeature(a,"stock_management");
  if(new URL(req.url).search)return nc(fail("RW_INVALID_SCOPE","Use current session.",422));
  let c;try{const raw=await req.text();if(raw.length>8192)throw new Error();c=parseLiveTransferExecution(JSON.parse(raw));}catch{return nc(fail("INVALID_TRANSFER_EXECUTION","Invalid transfer command.",422));}
  if(!rwTransferExecutionRoleAllowed(a.branchRole,c.action))return nc(fail("RW_FORBIDDEN","Access denied.",403));
  const db=getPrimarySupabaseServiceClient(),common={p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId};
  const access=await db.rpc("rw_require_live_actor_v1",{...common,p_owner:c.action!=="receive_line"});
  if(access.error)return nc(fail("RW_FORBIDDEN","Access denied.",403));
  const gate=await db.from("rw_live_branch_release").select("stage,transfer_draft_enabled,transfer_execution_enabled").eq("tenant_id",a.tenantId).eq("branch_id",a.branchId).maybeSingle();
  if(gate.error)return disabled();
  if(gate.data?.stage!=="readiness"||gate.data.transfer_draft_enabled!==true||gate.data.transfer_execution_enabled!==true)return nc(fail("RW_TRANSFER_EXECUTION_DISABLED","Branch execution disabled.",403));
  const args={...common,p_transfer:c.transferId,p_request:c.requestId};
  const r=c.action==="approve"?await db.rpc("rw_live_approve_transfer_v1",args):c.action==="dispatch"?await db.rpc("rw_live_dispatch_v1",args):await db.rpc("rw_live_branch_receive_v1",{...args,p_sku:c.sku,p_quantity:c.quantity});
  if(r.error){
   const code=r.error.message?.split("\n")[0]??"";
   if(["RW_TRANSFER_SCOPE","RW_FORBIDDEN","FORBIDDEN_PROCUREMENT","RW_THB_REQUIRED","RW_TRANSFER_EXECUTION_DISABLED"].includes(code))return nc(fail("RW_FORBIDDEN","Access denied.",403));
   if(conflicts.has(code))return nc(fail(code,"Transfer rejected.",409));
   return nc(fail("RW_TRANSFER_EXECUTION_UNAVAILABLE","Transfer unavailable.",503));
  }
  return nc(ok(r.data));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_TRANSFER_EXECUTION_UNAVAILABLE","Transfer unavailable.",503));}
}
