import {fail,ok} from "@/lib/http";
import {requirePosSession,requirePermission,requireActiveShift,PosGuardError} from "@/lib/pos-session-guard";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {requireOpticalRetailEntitlement} from "@/lib/server/optical-entitlement";
import {getTenantPosMenuOverrides} from "@/lib/server/pos-menu-policy-service";
import {isCustomPosMenuVisible} from "@/lib/pos-menu-policy";
import {getOpticalShiftUiPolicy} from "@/lib/server/optical-shift-ui-policy";
import {appendAuditLog} from "@/lib/audit-log";
import {invalidatePosSalesListCacheForScope} from "@/lib/services/pos-sales-list-service";
import type {BranchRole} from "@pos/shared-types";

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Non-financial note correction only; do not reuse the payment-deleting sales-list writer. */
export async function POST(request:Request){
 try{
  const origin=request.headers.get("origin");
  if(origin&&origin!==new URL(request.url).origin)return fail("invalid_origin","Invalid request origin.",403);
  const scope=await requirePosSession();
  requirePermission(scope,"sales:list:view");
  requirePermission(scope,"sale:create");
  if(scope.session.role!=="owner"&&scope.session.role!=="manager")return fail("optical_note_role_denied","Only a store owner or manager may edit notes.",403);
  const {tenant_id:tenantId,branch_id:branchId,user_id:userId}=scope.session;
  if(!await requireOpticalRetailEntitlement(tenantId)||!isCustomPosMenuVisible("main.sales_list",await getTenantPosMenuOverrides(tenantId),true)||!(await getOpticalShiftUiPolicy(tenantId)).enabled)
    return fail("optical_note_denied","Optical sales management is not enabled.",403);
  const {shift}=await requireActiveShift(scope);
  const body=await request.json().catch(()=>null) as {order_id?:string;approval_id?:string;note?:unknown;expected_note?:unknown}|null;
  if(!body||!uuid.test(body.order_id??"")||!uuid.test(body.approval_id??"")||typeof body.note!=="string"||body.note.length>500||(body.expected_note!==null&&typeof body.expected_note!=="string"))
    return fail("optical_note_invalid","Invalid bill, approval or note.",422);
  const db=getSupabaseServiceClient(), now=new Date().toISOString(),note=body.note.trim()||null;
  const order=await db.from("orders").select("id,notes,metadata,updated_at")
    .eq("tenant_id",tenantId).eq("branch_id",branchId).eq("shift_id",shift.id).eq("id",body.order_id!)
    .eq("status","queued").eq("paid_total",0).is("payment_completed_at",null).maybeSingle();
  if(order.error)return fail("optical_note_lookup_failed","Unable to verify bill.",503);
  if(!order.data||!order.data.updated_at)return fail("optical_note_not_eligible","Only unpaid queued bills in the active shift can be edited.",409);
  // The original note from the editor detects stale drafts before consuming PIN.
  if((order.data.notes??null)!==body.expected_note)return fail("optical_note_changed","Another operator edited this note. Refresh before requesting a new PIN.",409);
  const approval=await db.from("manager_pin_approvals").select("id,approved_by")
    .eq("id",body.approval_id!).eq("tenant_id",tenantId).eq("branch_id",branchId).eq("requested_by",userId)
    .eq("action","sales_record_edit").eq("target_table","orders").eq("target_id",body.order_id!)
    .gt("expires_at",now).is("consumed_at",null).maybeSingle();
  if(approval.error||!approval.data?.approved_by)return fail("optical_note_approval_required","Valid manager PIN required.",403);
  const approver=await db.from("user_branch_roles").select("user_id,users_profiles!inner(is_active)")
    .eq("tenant_id",tenantId).eq("branch_id",branchId).eq("user_id",approval.data.approved_by)
    .in("role",["owner","manager"]).eq("users_profiles.is_active",true).limit(1).maybeSingle();
  if(approver.error||!approver.data)return fail("optical_note_approver_denied","Store owner or manager PIN required.",403);
  const consumed=await db.from("manager_pin_approvals").update({consumed_at:now})
    .eq("id",approval.data.id).eq("tenant_id",tenantId).eq("branch_id",branchId).eq("requested_by",userId)
    .eq("action","sales_record_edit").eq("target_table","orders").eq("target_id",body.order_id!)
    .gt("expires_at",now).is("consumed_at",null).select("id").maybeSingle();
  if(consumed.error||!consumed.data)return fail("optical_note_approval_used","Approval expired or used. Request a new PIN.",409);
  const metadata=order.data.metadata&&typeof order.data.metadata==="object"&&!Array.isArray(order.data.metadata)?order.data.metadata:{};
  const updated=await db.from("orders").update({notes:note,updated_at:now,metadata:{...metadata,optical_last_note_edit:{at:now,actor:userId,approval_id:approval.data.id,previous_note:order.data.notes??null}}})
    .eq("tenant_id",tenantId).eq("branch_id",branchId).eq("shift_id",shift.id).eq("id",body.order_id!)
    .eq("status","queued").eq("paid_total",0).is("payment_completed_at",null).eq("updated_at",order.data.updated_at).select("id").maybeSingle();
  if(updated.error||!updated.data)return fail("optical_note_changed","Bill changed or update not confirmed. Refresh before requesting a new PIN.",409);
  await appendAuditLog({tenantId,branchId,actorUserId:userId,actorRole:scope.session.role as BranchRole,
    action:"optical_sales_note_edited",targetTable:"orders",targetId:body.order_id!,metadata:{approval_id:approval.data.id},beforeData:{notes:order.data.notes??null},afterData:{notes:note}});
  invalidatePosSalesListCacheForScope({tenantId,branchId});
  const response=ok({updated:true});response.headers.set("Cache-Control","private, no-store");return response;
 }catch(error){if(error instanceof PosGuardError)return fail(error.code,error.message,error.status);return fail("optical_note_unavailable","Unable to confirm note edit. Refresh before retry.",503);}
}
