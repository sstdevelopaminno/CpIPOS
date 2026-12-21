import {PosGuardError,requirePosSession,requirePermission} from "@/lib/pos-session-guard";
import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {requireTenantFeature} from "@/lib/feature-gate";
import {loadPosRuntimeDevicePolicyForSession} from "@/lib/pos-device-status";
import {checkRwLegacyWriteFence} from "@/lib/server/rw-legacy-write-fence";
import {invalidatePosScopeRuntimeCaches} from "@/lib/pos-cache-invalidation";
import {invalidatePosSalesListCacheForScope} from "@/lib/services/pos-sales-list-service";
import {isPos118TakeawayTarget,pos118ExclusiveTakeawayCandidateEnabled,pos118RecoveryKey} from "@/lib/pos118/takeaway-cashier-server";
import {parseRefundRequest,parseRefundConfirmation,parseRefundReservation,parseRefundQuote,parseRefundSummary} from "@/lib/pos118/checkout-contract";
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
/** Source-only manager refund endpoint; never automate transfer or drawer payout. */
export async function POST(req:Request){
 if(!pos118ExclusiveTakeawayCandidateEnabled()||process.env.POS118_FULL_CASH_REFUND_ENABLED!=="true")return noStore(fail("not_found","Not found",404));
 if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")
   return noStore(fail("pos118_refund_scope","ไม่มีสิทธิ์",403));
 try{
  const scope=await requirePosSession(),s=scope.session;
  if(!isPos118TakeawayTarget(scope)||!scope.user.is_active||!s.shift_id||!["owner","manager"].includes(s.role)||
     req.headers.get("x-pos118-recovery-key")!==pos118RecoveryKey(scope))
    return noStore(fail("pos118_refund_scope","ไม่มีสิทธิ์",403));
  requirePermission(scope,"sales:list:view");requirePermission(scope,"receipts:view");
  await requireTenantFeature(s.tenant_id,"core_pos_sales",s.branch_id);
  if(await checkRwLegacyWriteFence(s.tenant_id,s.branch_id)||(await loadPosRuntimeDevicePolicyForSession(s)).block_sales)
    return noStore(fail("pos118_refund_scope","เครื่องไม่พร้อมทำรายการ",423));
  const auth=await getPosApiAuthContext({requireBranchScope:true,requiredPermission:"sales:list:view"});
  if(auth.tenantId!==s.tenant_id||auth.branchId!==s.branch_id||auth.userId!==s.user_id)
    return noStore(fail("pos118_refund_scope","ไม่มีสิทธิ์",403));
  let request:ReturnType<typeof parseRefundRequest>;
  try{request=parseRefundRequest(await body(req));}catch{return noStore(fail("pos118_refund_invalid","ข้อมูลคืนเงินไม่ถูกต้อง",422));}
  const db=getSupabaseServiceClient();
  if(request.action==="quote"){
   const result=await db.rpc("pos118_refund_quote_v1",{p_session:s.id,p_order_no:request.order_no});
   if(result.error)return noStore(fail("pos118_refund_lookup","ไม่พบบิลที่คืนได้ หรือมีรายการคืนเงินค้างอยู่",409));
   return noStore(ok(parseRefundQuote(result.data)));
  }
  if(request.action==="summary"){
   const result=await db.rpc("pos118_refund_shift_summary_v1",{p_session:s.id});
   if(result.error)return noStore(fail("pos118_refund_summary","ตรวจสอบยอดไม่ได้",503));
   return noStore(ok(parseRefundSummary(result.data)));
  }
  // Only prepare receives the manager PIN. Never log, echo or persist it in the client.
  const terms={p_session:s.id,p_order:request.order_id,p_request:request.request_id,p_refund_satang:request.refund_satang,
    p_return_stock:request.return_stock,p_reason:request.reason};
  const result=request.action==="prepare"?await db.rpc("pos118_prepare_full_cash_refund_v1",{...terms,p_manager_pin:request.manager_pin}):
   await db.rpc("pos118_finish_full_cash_refund_v1",{...terms,p_cash_returned:request.cash_returned});
  if(result.error){
   if(result.error.code==="42501")return noStore(fail("pos118_refund_scope","ไม่มีสิทธิ์",403));
   return noStore(fail("pos118_refund_unconfirmed","ยังยืนยันผลคืนเงินไม่ได้ ห้ามจ่ายคืนซ้ำ ตรวจประวัติก่อน",503));
  }
  if(request.action==="prepare")return noStore(ok(parseRefundReservation(result.data,request)));
  const confirmation=parseRefundConfirmation(result.data,request);
  if(confirmation.status==="recorded"){
   invalidatePosScopeRuntimeCaches({tenantId:s.tenant_id,branchId:s.branch_id});
   invalidatePosSalesListCacheForScope({tenantId:s.tenant_id,branchId:s.branch_id});
  }
  return noStore(ok(confirmation));
 }catch(error){
  if(error instanceof PosGuardError)return noStore(fail(error.code,"ไม่มีสิทธิ์",error.status));
  return noStore(fail("pos118_refund_unconfirmed","ยังยืนยันผลคืนเงินไม่ได้ ห้ามจ่ายคืนซ้ำ ตรวจประวัติก่อน",503));
 }
}
