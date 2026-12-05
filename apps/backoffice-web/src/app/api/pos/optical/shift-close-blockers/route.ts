import {NextResponse} from "next/server";
import {requirePosSession,requireActiveShift,requirePermission,PosGuardError,withPosSessionCookie} from "@/lib/pos-session-guard";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {getOpticalShiftUiPolicy} from "@/lib/server/optical-shift-ui-policy";
import {getTenantPosCurrencyCode} from "@/lib/server/custom-pos-currency";
import {orderCurrencyFromMetadata} from "@/lib/pos-money";
import {invalidatePosScopeRuntimeCaches} from "@/lib/pos-cache-invalidation";
import {appendAuditLog} from "@/lib/audit-log";
import type {BranchRole} from "@pos/shared-types";

export async function GET(request?:Request){
  try{
    const scope=await requirePosSession();
    requirePermission(scope,"shift:close");
    const {shift}=await requireActiveShift(scope);
    if(!["owner","manager","accountant"].includes(scope.session.role) && shift.opened_by!==scope.session.user_id)
      return NextResponse.json({data:null,error:{code:"shift_close_forbidden",message:"Staff can inspect only their own closing shift."}},{status:403});
    const policy=await getOpticalShiftUiPolicy(scope.session.tenant_id);
    if(!policy.enabled)
      return NextResponse.json({data:null,error:{code:"optical_not_enabled",message:"Optical shift is not enabled."}},{status:403});
    const supabase=getSupabaseServiceClient();
    const identity=await supabase.from("shifts").select("metadata").eq("id",shift.id)
      .eq("tenant_id",scope.session.tenant_id).eq("branch_id",scope.session.branch_id)
      .eq("status","open").maybeSingle();
    if(identity.error||!identity.data)
      return NextResponse.json({data:null,error:{code:"shift_lookup_degraded",message:"Cannot verify the active shift."}},{status:503});
    const metadata=identity.data.metadata as Record<string,unknown>|null;
    if(metadata?.business_shift_mode!=="optical_daily")
      return NextResponse.json({data:null,error:{code:"optical_shift_legacy_review_required",message:"This shift requires IT review."}},{status:409});
    const params=request?new URL(request.url).searchParams:new URLSearchParams();
    const workspace=params.get("workspace")==="1";
    // The existing shift-close preflight stays lightweight and independent of
    // extra evidence lookups used only by the management workspace.
    if(!workspace){
      const pending=await supabase.from("orders").select("id,order_no,status,total_amount,grand_total",{count:"exact"})
        .eq("tenant_id",scope.session.tenant_id).eq("branch_id",scope.session.branch_id)
        .eq("shift_id",shift.id).not("status","in","(completed,cancelled)")
        .order("created_at",{ascending:true}).order("id").limit(5);
      if(pending.error||pending.count===null)
        return NextResponse.json({data:null,error:{code:"optical_shift_pending_orders_unavailable",message:"Cannot verify pending sales."}},{status:503});
      const response=NextResponse.json({data:{shift_id:shift.id,count:pending.count,
        blockers:(pending.data??[]).map(o=>({order_id:o.id,order_no:o.order_no,status:o.status,total:o.grand_total??o.total_amount??null}))},error:null});
      response.headers.set("cache-control","private, no-store");
      return withPosSessionCookie(response,scope.session.id);
    }
    const raw=Number(params.get("page")??1);
    const page=Number.isSafeInteger(raw)&&raw>0?Math.min(raw,1000000):1;
    const size=10;
    const tenantId=scope.session.tenant_id,branchId=scope.session.branch_id;
    const query=supabase.from("orders").select("id,order_no,status,total_amount,grand_total,paid_total,payment_completed_at,cash_received,created_at,order_type,table_id,metadata,payments!payments_order_id_fkey(id),transfer_payment_verifications!transfer_payment_verifications_order_id_fkey(id)",{count:"exact"})
      .eq("tenant_id",tenantId).eq("branch_id",branchId)
      .eq("shift_id",shift.id).not("status","in","(completed,cancelled)")
      .eq("payments.tenant_id",tenantId).eq("payments.branch_id",branchId)
      .eq("transfer_payment_verifications.tenant_id",tenantId).eq("transfer_payment_verifications.branch_id",branchId)
      .limit(1,{referencedTable:"payments"}).limit(1,{referencedTable:"transfer_payment_verifications"})
      .order("created_at",{ascending:true}).order("id");
    const pending=await query.range((page-1)*size,page*size-1);
    if(pending.error||pending.count===null)
      return NextResponse.json({data:null,error:{code:"optical_shift_pending_orders_unavailable",message:"Cannot verify pending sales."}},{status:503});
    const rows=pending.data??[];
    // A provider intent has no orders FK in the current schema. Fetch evidence
    // for at most this page's IDs; any evidence or ambiguous read blocks cancel.
    const intents=rows.length?await supabase.from("pos_payment_intents").select("order_id")
      .eq("tenant_id",tenantId).eq("branch_id",branchId).in("order_id",rows.map(o=>o.id)).limit(1000):{data:[],error:null};
    if(intents.error)return NextResponse.json({data:null,error:{code:"optical_pending_evidence_unavailable",message:"Cannot verify payment evidence."}},{status:503});
    const intentIds=new Set((intents.data??[]).map(i=>i.order_id));
    const incomplete=(intents.data??[]).length>=1000;
    const lak=await getTenantPosCurrencyCode(tenantId)==="LAK";
    const response=NextResponse.json({data:{shift_id:shift.id,count:pending.count,page,size,
      blockers:rows.map(o=>{
        const paymentEvidence=incomplete||o.paid_total===null||Number(o.paid_total)!==0||o.payment_completed_at!==null||
          Number(o.cash_received??0)!==0||!Array.isArray(o.payments)||o.payments.length>0||
          !Array.isArray(o.transfer_payment_verifications)||o.transfer_payment_verifications.length>0||intentIds.has(o.id);
        return {order_id:o.id,order_no:o.order_no,status:o.status,total:o.grand_total??o.total_amount??null,
          created_at:o.created_at,paid_total:o.paid_total,currency_code:orderCurrencyFromMetadata(o.metadata),payment_evidence:paymentEvidence,
          can_cancel:lak&&orderCurrencyFromMetadata(o.metadata)==="LAK"&&scope.permissions.includes("sale:create")&&o.status==="queued"&&o.order_type==="takeaway"&&o.table_id===null&&!paymentEvidence};
      })},error:null});
    response.headers.set("cache-control","private, no-store");
    return withPosSessionCookie(response,scope.session.id);
  }catch(error){
    if(error instanceof PosGuardError)
      return NextResponse.json({data:null,error:{code:error.code,message:error.message}},{status:error.status});
    return NextResponse.json({data:null,error:{code:"optical_pending_check_failed",message:"Cannot verify pending sales."}},{status:503});
  }
}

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
