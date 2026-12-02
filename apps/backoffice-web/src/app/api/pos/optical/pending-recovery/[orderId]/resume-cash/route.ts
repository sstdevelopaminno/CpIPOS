import {after,NextResponse} from "next/server";
import {getCurrentLanguage} from "@/lib/i18n";
import {queueVerifiedOpticalRecoveryReceipt} from "@/lib/server/optical-recovery-receipt";
import {requirePosSession,requireActiveShift,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
import {FeatureGateError,requireTenantFeature} from "@/lib/feature-gate";
import {loadPosRuntimeDevicePolicyForSession} from "@/lib/pos-device-status";
import {getOpticalShiftUiPolicy} from "@/lib/server/optical-shift-ui-policy";
import {isCustomPosMenuVisible} from "@/lib/pos-menu-policy";
import {getTenantPosMenuOverrides} from "@/lib/server/pos-menu-policy-service";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {invalidatePosScopeRuntimeCaches} from "@/lib/pos-cache-invalidation";
import {invalidatePosSalesListCacheForScope} from "@/lib/services/pos-sales-list-service";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function reply(data:unknown,code:string|null,status=200){
 return NextResponse.json({data,error:code?{code}:null},{status,headers:{"Cache-Control":"private, no-store"}});
}
function isAmount(v:unknown):v is number{
 return typeof v==="number"&&Number.isFinite(v)&&v>0&&v<10000000000&&Math.abs(v*100-Math.round(v*100))<0.0001;
}
/** Candidate only. No historical or transfer recovery, no shared payment fallback. */
export async function POST(request:Request,context:{params:Promise<{orderId:string}>}){
 try{
  const scope=await requirePosSession();
  requirePermission(scope,"sales:list:view");
  requirePermission(scope,"sale:create");
  requirePermission(scope,"receipts:view");
  // Separate from cancellation; neither flag is configured by this draft.
  if(process.env.OPTICAL_RESUME_CASH_V1_ENABLED!=="true")return reply(null,"optical_resume_not_released",503);
  if(request.headers.get("origin")!==new URL(request.url).origin)return reply(null,"optical_resume_origin_denied",403);
  const tenantId=scope.session.tenant_id,branchId=scope.session.branch_id;
  const policy=await getOpticalShiftUiPolicy(tenantId);
  if(!policy.enabled||policy.currency!=="LAK"||policy.country!=="LA"||policy.timeZone!=="Asia/Vientiane")
   return reply(null,"optical_resume_denied",403);
  await requireTenantFeature(tenantId,"core_pos_sales",branchId);
  if(!isCustomPosMenuVisible("main.sales_list",await getTenantPosMenuOverrides(tenantId),true))
   return reply(null,"optical_recovery_menu_locked",403);
  const device=await loadPosRuntimeDevicePolicyForSession(scope.session);
  if(device.block_sales)return reply(null,"pos_device_unavailable",423);
  const {shift}=await requireActiveShift(scope);
  const {orderId}=await context.params;
  const requestId=request.headers.get("x-idempotency-key");
  if(!uuid.test(orderId)||!requestId||!uuid.test(requestId))return reply(null,"invalid_recovery_identifier",422);
  const raw:unknown=await request.json().catch(()=>null);
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return reply(null,"invalid_recovery_request",422);
  const body=raw as Record<string,unknown>;
  if(Object.keys(body).some(k=>!["cash_received","expected_due","confirm_cash_received"].includes(k))||
    !isAmount(body.cash_received)||!isAmount(body.expected_due)||body.cash_received<body.expected_due||body.confirm_cash_received!==true)
   return reply(null,"optical_resume_confirmation_required",422);
  const db=getSupabaseServiceClient();
  const {data,error}=await db.rpc("optical_resume_pending_cash_v1",{
   p_tenant_id:tenantId,p_branch_id:branchId,p_shift_id:shift.id,p_order_id:orderId,p_actor:scope.session.user_id,
   p_session_id:scope.session.id,p_request_id:requestId,p_cash_received:body.cash_received,
   p_expected_due:body.expected_due,p_confirm_cash_received:true
  });
  if(error){
   const message=String(error.message??"");
   if(["OPTICAL_RESUME_SESSION_DENIED","OPTICAL_RESUME_SERVICE_ROLE_REQUIRED","OPTICAL_PAYMENT_CASHIER_FORBIDDEN","OPTICAL_PAYMENT_CONTRACT_NOT_LAK"].includes(message))
    return reply(null,"optical_resume_denied",403);
   if(message==="OPTICAL_RESUME_ORDER_NOT_FOUND")return reply(null,"order_not_found",404);
   if(["OPTICAL_RESUME_STALE_TOTAL","OPTICAL_RESUME_OVERDUE_OR_INVALID_SHIFT","OPTICAL_RESUME_RECONCILIATION_REQUIRED","OPTICAL_RESUME_AMOUNT_INVALID","OPTICAL_PAYMENT_INSUFFICIENT_AVAILABLE_STOCK"].includes(message)||error.code==="55P03")
    return reply(null,"optical_resume_reconciliation_required",409);
   return reply(null,"optical_resume_result_unverified",503);
  }
  const result=Array.isArray(data)?data[0]:null;
  if(result?.order_id!==orderId||result?.order_status!=="completed"||typeof result.duplicate_request!=="boolean"||
    Number(result.total_paid)!==body.expected_due||Number(result.cash_received)!==body.cash_received||
    Math.round(Number(result.change_amount)*100)!==Math.round((body.cash_received-body.expected_due)*100))
   return reply(null,"optical_resume_result_unverified",503);
  invalidatePosScopeRuntimeCaches({tenantId,branchId});
  invalidatePosSalesListCacheForScope({tenantId,branchId});
  // Only a newly committed payment may initiate original receipt dispatch.
  // Replay never prints or opens a drawer; any print failure is separate from payment.
  const receiptEnabled=process.env.OPTICAL_RESUME_RECEIPT_V1_ENABLED==="true";
  const receiptDispatch=result.duplicate_request?"not_repeated":receiptEnabled?"scheduled":"not_enabled";
  if(receiptEnabled&&!result.duplicate_request){
   const language=await getCurrentLanguage().catch(()=>"th" as const);
   after(async()=>{
    try{
     await queueVerifiedOpticalRecoveryReceipt({scope,orderId,shiftId:shift.id,requestId,
      due:body.expected_due as number,cash:body.cash_received as number,language});
    }catch(error){
     // Do not disclose customer data, payment details or printer network configuration.
     console.warn("[optical-recovery] receipt dispatch unverified",{orderId,reason:error instanceof Error&&error.message.startsWith("optical_receipt_")?error.message:"optical_receipt_dispatch_failed"});
    }
   });
  }
  return reply({order_id:result.order_id,order_status:result.order_status,total_paid:Number(result.total_paid),
   cash_received:Number(result.cash_received),change_amount:Number(result.change_amount),duplicate_request:result.duplicate_request,receipt_dispatch:receiptDispatch},null);
 }catch(error){
  if(error instanceof PosGuardError||error instanceof FeatureGateError)return reply(null,error.code,error.status);
  return reply(null,"optical_resume_result_unverified",503);
 }
}
