import {NextResponse} from "next/server";
import {requirePosSession,requireActiveShift,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
import {getOpticalShiftUiPolicy} from "@/lib/server/optical-shift-ui-policy";
import {isCustomPosMenuVisible} from "@/lib/pos-menu-policy";
import {getTenantPosMenuOverrides} from "@/lib/server/pos-menu-policy-service";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {resolveOpticalDailyShift} from "@/lib/pos-optical-daily-shift";

function respond(data:unknown,error:unknown,status=200){
  return NextResponse.json({data,error},{status,headers:{"Cache-Control":"private, no-store"}});
}

/** Only the current branch/active Optical shift; no payment or cancellation side effects. */
export async function GET(request:Request){
  try{
    const scope=await requirePosSession();
    requirePermission(scope,"sales:list:view");
    const policy=await getOpticalShiftUiPolicy(scope.session.tenant_id);
    if(!policy.enabled || !policy.country || !policy.currency || !policy.timeZone)
      return respond(null,{code:"optical_recovery_denied"},403);
    if(!isCustomPosMenuVisible("main.sales_list",await getTenantPosMenuOverrides(scope.session.tenant_id),true))
      return respond(null,{code:"optical_recovery_menu_locked"},403);
    const {shift}=await requireActiveShift(scope);
    const db=getSupabaseServiceClient();
    const tenant=scope.session.tenant_id,branch=scope.session.branch_id;
    const identity=await db.from("shifts").select("metadata").eq("id",shift.id)
      .eq("tenant_id",tenant).eq("branch_id",branch).eq("status","open").maybeSingle();
    if(identity.error||!identity.data) return respond(null,{code:"shift_lookup_failed"},503);
    if(identity.data.metadata?.business_shift_mode!=="optical_daily")return respond(null,{code:"optical_legacy_shift_review"},409);
    const schedule=resolveOpticalDailyShift({openedAt:shift.opened_at,country:policy.country,approvedTimeZone:policy.timeZone});
    if(!schedule)return respond(null,{code:"optical_schedule_unavailable"},409);
    const raw=new URL(request.url).searchParams.get("page")??"0";
    if(!/^\d{1,4}$/.test(raw))return respond(null,{code:"invalid_page"},422);
    const page=Number(raw),size=20;
    const pending=await db.from("orders").select("id,order_no,status,created_at,grand_total,total_amount,paid_total,metadata",{count:"exact"})
      .eq("tenant_id",tenant).eq("branch_id",branch).eq("shift_id",shift.id)
      .not("status","in","(completed,cancelled)").order("created_at").order("id").range(page*size,page*size+size-1);
    if(pending.error||pending.count===null)return respond(null,{code:"pending_orders_unavailable"},503);
    const ids=(pending.data??[]).map(o=>o.id);
    const evidence=ids.length?await db.from("payments").select("order_id",{count:"exact"})
      .eq("tenant_id",tenant).eq("branch_id",branch).in("order_id",ids).limit(1000):null;
    if(evidence&&(evidence.error||evidence.count===null||evidence.count!==(evidence.data??[]).length))
      return respond(null,{code:"payment_evidence_unavailable"},503);
    const paidIds=new Set((evidence?.data??[]).map(p=>p.order_id));
    const overdue=Date.now()>=schedule.cutoffAt.getTime();
    // A separate UI rollout gate remains unset until receipt and end-to-end UAT.
    const resumeCashEnabled=process.env.OPTICAL_RESUME_CASH_V1_ENABLED==="true"
      && process.env.OPTICAL_RESUME_CASH_UI_V1_ENABLED==="true"
      && !overdue && policy.country==="LA" && policy.currency==="LAK" && policy.timeZone==="Asia/Vientiane"
      && scope.session.shift_id===shift.id && scope.permissions.includes("sale:create") && scope.permissions.includes("receipts:view");
    return respond({count:pending.count,page,size,shift_id:shift.id,cutoff_at:schedule.cutoffAt.toISOString(),overdue,currency:policy.currency,resume_cash_enabled:resumeCashEnabled,
      records:(pending.data??[]).map(o=>({id:o.id,order_no:o.order_no,status:o.status,created_at:o.created_at,
        total:o.grand_total??o.total_amount,paid_total:o.paid_total,has_payment_records:paidIds.has(o.id),
        currency_code:typeof o.metadata?.currency_code==="string" && /^[A-Z]{3}$/.test(o.metadata.currency_code) ? o.metadata.currency_code : null,
        currency_verified:o.metadata?.currency_code===policy.currency}))},null);
  }catch(error){
    if(error instanceof PosGuardError)return respond(null,{code:error.code},error.status);
    return respond(null,{code:"optical_recovery_unavailable"},503);
  }
}
