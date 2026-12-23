import {PosGuardError,requirePosSession,requirePermission} from "@/lib/pos-session-guard";
import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {requireTenantFeature} from "@/lib/feature-gate";
import {loadPosRuntimeDevicePolicyForSession} from "@/lib/pos-device-status";
import {checkRwLegacyWriteFence} from "@/lib/server/rw-legacy-write-fence";
import {invalidatePosScopeRuntimeCaches} from "@/lib/pos-cache-invalidation";
import {invalidatePosSalesListCacheForScope} from "@/lib/services/pos-sales-list-service";
import {isPos118TakeawayTarget,pos118ExclusiveTakeawayCandidateEnabled,pos118DirectFoodCandidateEnabled,pos118RecoveryKey} from "@/lib/pos118/takeaway-cashier-server";
import {parseRecoveryCommand,parseRecoveryBills,parseRecoveryResult} from "@/lib/pos118/unpaid-recovery-contract";
import {ok,fail} from "@/lib/http";

function noStore(r:Response){r.headers.set("Cache-Control","private, no-store");return r;}
async function body(req:Request):Promise<unknown>{
 if(!req.body)throw Error("body");
 const reader=req.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
 let n=0,s="";
 try{for(;;){const part=await reader.read();if(part.done)break;n+=part.value.byteLength;
   if(n>8192){void reader.cancel().catch(()=>{});throw Error("body_size");}
   s+=decoder.decode(part.value,{stream:true});}
   return JSON.parse(s+decoder.decode());
 }finally{reader.releaseLock();}
}
/** Source-only. Recovery is an explicit audited, no-cash manager cancellation. */
export async function POST(req:Request){
 if(!pos118ExclusiveTakeawayCandidateEnabled()||process.env.POS118_UNPAID_RECOVERY_ENABLED!=="true")
  return noStore(fail("not_found","Not found",404));
 if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")
  return noStore(fail("pos118_recovery_scope","ไม่มีสิทธิ์",403));
 try{
  const scope=await requirePosSession(),s=scope.session;
  if(!isPos118TakeawayTarget(scope)||!scope.user.is_active||!s.shift_id||!["owner","manager"].includes(s.role)||
    req.headers.get("x-pos118-recovery-key")!==pos118RecoveryKey(scope))return noStore(fail("pos118_recovery_scope","ไม่มีสิทธิ์",403));
  requirePermission(scope,"sales:enter");requirePermission(scope,"sale:create");requirePermission(scope,"sales:list:view");requirePermission(scope,"receipts:view");
  await requireTenantFeature(s.tenant_id,"core_pos_sales",s.branch_id);
  if(await checkRwLegacyWriteFence(s.tenant_id,s.branch_id)||(await loadPosRuntimeDevicePolicyForSession(s)).block_sales)
   return noStore(fail("pos118_recovery_scope","เครื่องไม่พร้อมทำรายการ",423));
  const auth=await getPosApiAuthContext({requireBranchScope:true,requiredPermission:"sales:list:view"});
  if(auth.tenantId!==s.tenant_id||auth.branchId!==s.branch_id||auth.userId!==s.user_id)
   return noStore(fail("pos118_recovery_scope","ไม่มีสิทธิ์",403));
  let request:ReturnType<typeof parseRecoveryCommand>;
  try{request=parseRecoveryCommand(await body(req));}catch{return noStore(fail("pos118_recovery_invalid","ข้อมูลกู้คืนบิลไม่ถูกต้อง",422));}
  const db=getSupabaseServiceClient();
  if(request.action==="list"){
   const result=await db.rpc(pos118DirectFoodCandidateEnabled()?"pos118_list_orphaned_unpaid_with_food_v1":"pos118_list_orphaned_unpaid_v1",{p_session:s.id});
   if(result.error)return noStore(fail("pos118_recovery_lookup","ตรวจสอบบิลค้างไม่ได้",503));
   return noStore(ok(parseRecoveryBills(result.data)));
  }
  // Never log/echo/persist the manager PIN. The RPC verifies the same active
  // shift/device, original terminal session, amount, no payments, and audit.
  if(request.direct_food&&!pos118DirectFoodCandidateEnabled())return noStore(fail("pos118_recovery_unconfirmed","ปิดการกู้คืนรายการอาหารชั่วคราว ตรวจสอบบิลเดิม",409));
  const result=request.direct_food?await db.rpc("pos118_cancel_direct_food_order_v1",{p_session:s.id,p_order:request.order_id,p_request:request.request_id,
   p_expected_total_satang:request.expected_total_satang,p_reason:request.reason,p_no_funds_confirmed:request.no_cash_confirmed,
   p_kitchen_stopped_confirmed:request.kitchen_stopped_confirmed,p_manager_pin:request.manager_pin}):
   await db.rpc("pos118_recover_unpaid_void_v1",{p_session:s.id,p_order:request.order_id,
   p_request:request.request_id,p_expected_total_satang:request.expected_total_satang,p_reason:request.reason,
   p_no_cash_confirmed:request.no_cash_confirmed,p_manager_pin:request.manager_pin});
  if(result.error){
   if(result.error.code==="42501")return noStore(fail("pos118_recovery_scope","ไม่มีสิทธิ์",403));
   return noStore(fail("pos118_recovery_unconfirmed","ยังยืนยันผลไม่ได้ ห้ามยกเลิกซ้ำด้วยคำขอใหม่ ตรวจสอบบิลเดิม",503));
  }
  const confirmation=parseRecoveryResult(result.data,request);
  if(confirmation.status==="cancelled"){
   invalidatePosScopeRuntimeCaches({tenantId:s.tenant_id,branchId:s.branch_id});
   invalidatePosSalesListCacheForScope({tenantId:s.tenant_id,branchId:s.branch_id});
  }
  return noStore(ok(confirmation));
 }catch(error){
  if(error instanceof PosGuardError)return noStore(fail(error.code,"ไม่มีสิทธิ์",error.status));
  return noStore(fail("pos118_recovery_unconfirmed","ยังยืนยันผลไม่ได้ ตรวจสอบคำขอเดิม",503));
 }
}
