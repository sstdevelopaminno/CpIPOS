import {NextResponse} from "next/server";
import {requirePosSession,requireActiveShift,requirePermission,PosGuardError,withPosSessionCookie} from "@/lib/pos-session-guard";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {getOpticalShiftUiPolicy} from "@/lib/server/optical-shift-ui-policy";
import {getTenantPosCurrencyCode} from "@/lib/server/custom-pos-currency";
import {invalidatePosScopeRuntimeCaches} from "@/lib/pos-cache-invalidation";
import {appendAuditLog} from "@/lib/audit-log";
import type {BranchRole} from "@pos/shared-types";
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const reject=(code:string,message:string,status:number)=>NextResponse.json({data:null,error:{code,message}},{status});
/** Only the explicit manager-PIN recovery path; never called by shift close. */
export async function POST(request:Request){
 try{
  const origin=request.headers.get("origin");
  if(origin&&origin!==new URL(request.url).origin)return reject("invalid_origin","Invalid request origin.",403);
  const scope=await requirePosSession();
  requirePermission(scope,"shift:close");requirePermission(scope,"sale:create");
  const {shift}=await requireActiveShift(scope);
  if(!["owner","manager","accountant"].includes(scope.session.role)&&shift.opened_by!==scope.session.user_id)
    return reject("shift_close_forbidden","Only the authorized closing shift can be recovered.",403);
  const tenantId=scope.session.tenant_id,branchId=scope.session.branch_id;
  const policy=await getOpticalShiftUiPolicy(tenantId);
  if(!policy.enabled||await getTenantPosCurrencyCode(tenantId)!=="LAK")
    return reject("optical_recovery_denied","Optical LAK recovery is not enabled.",403);
  const body=await request.json().catch(()=>null) as {shift_id?:string;order_id?:string;approval_id?:string;confirmed_no_funds?:boolean}|null;
  if(!body||body.shift_id!==shift.id||!uuid.test(body.order_id??"")||!uuid.test(body.approval_id??"")||body.confirmed_no_funds!==true)
    return reject("optical_recovery_invalid","Confirm the original unpaid bill and manager PIN.",422);
  // This new migration is a deployment gate. Never fall back to the older
  // queued cancellation RPC when the guarded RPC is unavailable.
  const db=getSupabaseServiceClient();
  const {data,error}=await db.rpc("optical_cancel_unpaid_shift_bill_tx",{
   p_tenant_id:tenantId,p_branch_id:branchId,p_shift_id:shift.id,p_order_id:body.order_id!,
   p_actor_user_id:scope.session.user_id,p_approval_id:body.approval_id!,
  });
  if(error){
   const message=error.message??"";
   if(message.includes("OPTICAL_RECOVERY_PAYMENT_EVIDENCE"))return reject("optical_recovery_payment_evidence","Payment evidence exists. Reconcile with manager; do not cancel.",409);
   if(message.includes("OPTICAL_RECOVERY_NOT_ELIGIBLE")||message.includes("ORDER_NOT_QUEUED"))return reject("optical_recovery_not_eligible","The bill state changed or is not eligible. Refresh.",409);
   if(message.includes("CANCELLATION_APPROVAL_INVALID"))return reject("optical_recovery_pin_invalid","Manager PIN approval is invalid or expired.",403);
   return reject("optical_recovery_unavailable","Guarded cancellation unavailable. Check state before retrying.",503);
  }
  const entry=Array.isArray(data)?data[0]:null;
  if(!entry||entry.id!==body.order_id||entry.status!=="cancelled")return reject("optical_recovery_outcome_unknown","Cancellation outcome is not verified. Refresh before retry.",503);
  void appendAuditLog({tenantId,branchId,actorUserId:scope.session.user_id,actorRole:scope.session.role as BranchRole,
   action:"pos_order_cancelled",targetTable:"orders",targetId:entry.id,
   metadata:{source:"optical_unpaid_shift_recovery",shift_id:shift.id,restored_ingredient_count:entry.restored_ingredient_count??0,restored_quantity:entry.restored_quantity??0}});
  invalidatePosScopeRuntimeCaches({tenantId,branchId});
  const response=NextResponse.json({data:{id:entry.id,status:entry.status},error:null});
  response.headers.set("cache-control","private, no-store");
  return withPosSessionCookie(response,scope.session.id);
 }catch(error){
  if(error instanceof PosGuardError)return reject(error.code,error.message,error.status);
  return reject("optical_recovery_unavailable","Unable to verify cancellation. Refresh before retrying.",503);
 }
}
