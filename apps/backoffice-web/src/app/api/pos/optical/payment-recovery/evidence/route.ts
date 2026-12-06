import {fail,ok} from "@/lib/http";
import {requirePosSession,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {requireOpticalRetailEntitlement} from "@/lib/server/optical-entitlement";
import {appendAuditLog} from "@/lib/audit-log";
import type {BranchRole} from "@pos/shared-types";
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const states=new Set(["queued_no_database_payment_evidence","sealed_cash_database_evidence","manual_reconciliation_required"]);
/** Explicit review only. Audit the observation; never cancel or initiate a payment. */
export async function POST(request:Request){
 try{
  if(process.env.OPTICAL_IMMUTABLE_CASH_TENDER_ENABLED!=="true")return fail("optical_evidence_not_released","Recovery evidence not enabled.",403);
  const origin=request.headers.get("origin");
  if(origin&&origin!==new URL(request.url).origin)return fail("invalid_origin","Invalid request origin.",403);
  const scope=await requirePosSession();
  requirePermission(scope,"sales:list:view");requirePermission(scope,"sale:create");
  if(scope.session.role!=="owner"&&scope.session.role!=="manager")return fail("optical_evidence_forbidden","Store owner or manager required.",403);
  const {tenant_id:tenantId,branch_id:branchId,user_id:actorId}=scope.session;
  if(!await requireOpticalRetailEntitlement(tenantId))return fail("optical_evidence_forbidden","Optical required.",403);
  const body=await request.json().catch(()=>null) as {order_id?:string}|null;
  if(!uuid.test(body?.order_id??""))return fail("optical_evidence_invalid","Invalid bill.",422);
  const {data,error}=await getSupabaseServiceClient().rpc("optical_cash_recovery_evidence_v1",{p_tenant_id:tenantId,p_branch_id:branchId,p_actor:actorId,p_order_id:body!.order_id!});
  if(error)return fail("optical_evidence_unavailable","Cannot confirm evidence. Do not collect again.",503);
  if(data==="not_found")return fail("order_not_found","Bill not found in current branch.",404);
  if(typeof data!=="string"||!states.has(data))return fail("optical_evidence_unavailable","Unknown evidence. Do not collect again.",503);
  const audit=await appendAuditLog({tenantId,branchId,actorUserId:actorId,actorRole:scope.session.role as BranchRole,action:"optical_cash_recovery_evidence_reviewed",targetTable:"orders",targetId:body!.order_id!,metadata:{evidence_state:data,physical_cash_confirmed:false}});
  if(!audit.inserted)return fail("optical_evidence_audit_failed","Review was not recorded. Do not collect again.",503);
  const response=ok({evidence_state:data,physical_cash_confirmed:false,can_auto_retry:false,can_auto_reverse:false});
  response.headers.set("Cache-Control","private, no-store");return response;
 }catch(e){if(e instanceof PosGuardError)return fail(e.code,e.message,e.status);return fail("optical_evidence_unavailable","Evidence not verified. Do not collect again.",503);}
}
