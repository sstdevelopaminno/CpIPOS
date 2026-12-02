import {NextResponse} from "next/server";
import {requirePosSession,requireActiveShift,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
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
const conflicts=["OPTICAL_CANCEL_ORDER_NOT_ELIGIBLE","OPTICAL_CANCEL_FINANCIAL_REVIEW_REQUIRED","OPTICAL_CANCEL_PRODUCT_SCOPE_INVALID","OPTICAL_CANCEL_SHIFT_NOT_ACTIVE"];
const denied=["OPTICAL_CANCEL_ACTOR_DENIED","OPTICAL_CANCEL_ENTITLEMENT_DENIED","OPTICAL_CANCEL_SHIFT_OWNER_REQUIRED","OPTICAL_CANCEL_APPROVAL_INVALID"];

/** Draft recovery route. Rollout stays off until SQL/security/UAT and #652 release gates pass. */
export async function POST(request:Request,context:{params:Promise<{orderId:string}>}){
 try{
  const scope=await requirePosSession();
  requirePermission(scope,"sales:list:view");
  requirePermission(scope,"sale:create");
  requirePermission(scope,"shift:close");
  // Not a public feature flag. No existing configuration is changed by this PR.
  if(process.env.OPTICAL_PENDING_RECOVERY_V1_ENABLED!=="true")
   return reply(null,"optical_recovery_not_released",503);
  // Cookie-authenticated mutation: browser origin must match the public request URL.
  const origin=request.headers.get("origin");
  if(!origin||origin!==new URL(request.url).origin)return reply(null,"optical_recovery_origin_denied",403);
  const tenantId=scope.session.tenant_id,branchId=scope.session.branch_id;
  const policy=await getOpticalShiftUiPolicy(tenantId);
  if(!policy.enabled)return reply(null,"optical_recovery_denied",403);
  if(!isCustomPosMenuVisible("main.sales_list",await getTenantPosMenuOverrides(tenantId),true))
   return reply(null,"optical_recovery_menu_locked",403);
  const {shift}=await requireActiveShift(scope);
  const {orderId}=await context.params;
  if(!uuid.test(orderId))return reply(null,"invalid_order_id",422);
  const raw:unknown=await request.json().catch(()=>null);
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return reply(null,"invalid_recovery_request",422);
  const body=raw as Record<string,unknown>;
  if(Object.keys(body).some(k=>!["approval_id","reason","confirm_no_external_tender"].includes(k)))
   return reply(null,"invalid_recovery_request",422);
  const approval=body.approval_id,reason=typeof body.reason==="string"?body.reason.trim():"";
  if(typeof approval!=="string"||!uuid.test(approval)||reason.length<8||reason.length>500||body.confirm_no_external_tender!==true)
   return reply(null,"optical_cancel_confirmation_required",422);
  // The single RPC owns all validation, row locks, approval consumption and audit.
  // Never retry via the shared cancellation endpoint or a direct UPDATE.
  const db=getSupabaseServiceClient();
  const {data,error}=await db.rpc("optical_cancel_unpaid_pending_v1",{
   p_tenant_id:tenantId,p_branch_id:branchId,p_shift_id:shift.id,p_order_id:orderId,
   p_actor:scope.session.user_id,p_approval_id:approval,p_reason:reason,p_confirm_no_external_tender:true
  });
  if(error){
   const message=String(error.message??"");
   if(denied.includes(message))return reply(null,message.toLowerCase(),403);
   if(message==="OPTICAL_CANCEL_ORDER_NOT_FOUND")return reply(null,"order_not_found",404);
   if(conflicts.includes(message)||error.code==="55P03")return reply(null,"optical_cancel_reconciliation_required",409);
   return reply(null,"optical_cancel_unavailable",503);
  }
  const result=Array.isArray(data)?data[0]:null;
  if(result?.order_id!==orderId||result?.order_status!=="cancelled"||typeof result.duplicate_request!=="boolean")
   return reply(null,"optical_cancel_result_unverified",503);
  invalidatePosScopeRuntimeCaches({tenantId,branchId});
  invalidatePosSalesListCacheForScope({tenantId,branchId});
  return reply({order_id:result.order_id,order_status:result.order_status,duplicate_request:result.duplicate_request},null);
 }catch(error){
  if(error instanceof PosGuardError)return reply(null,error.code,error.status);
  return reply(null,"optical_cancel_unavailable",503);
 }
}
