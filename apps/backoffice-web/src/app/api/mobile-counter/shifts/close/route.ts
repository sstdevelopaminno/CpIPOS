import { NextResponse } from "next/server";
import { requireMobileCounterPilot } from "@/lib/server/mobile-counter-pilot-guard";
import { PosGuardError, requirePermission, updateCachedPosSessionShift } from "@/lib/pos-session-guard";
import { FeatureGateError } from "@/lib/feature-gate";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { appendAuditLog } from "@/lib/audit-log";

export const dynamic = "force-dynamic";
function reply(code:string,status:number) {
  return NextResponse.json({data:null,error:{code}},{status,headers:{"Cache-Control":"private, no-store"}});
}
/** Empty-shift pilot only. Financial closure must use the reviewed RW ledger transaction. */
export async function POST(request:Request) {
  try {
    const origin=process.env.MOBILE_COUNTER_LOGIN_ORIGIN?.trim();
    if(process.env.MOBILE_COUNTER_ONLY_DEPLOYMENT!=="true" ||
      process.env.MOBILE_COUNTER_SHIFT_ENABLED!=="true" ||
      process.env.MOBILE_COUNTER_EMPTY_SHIFT_CLOSE_ENABLED!=="true" ||
      process.env.MOBILE_COUNTER_CHECKOUT_ENABLED==="true" ||
      !origin || new URL(request.url).origin!==origin || request.headers.get("origin")!==origin)
      return reply("mobile_close_not_released",403);
    const {scope,shift}=await requireMobileCounterPilot();
    requirePermission(scope,"shift:close");
    const s=scope.session;
    const body=await request.json().catch(()=>null);
    const amount=body?.closing_cash;
    if(!body||Object.keys(body).some(k=>k!=="closing_cash")||typeof amount!=="number"||
      !Number.isFinite(amount)||amount<0||amount>99_999_999.99||
      Math.abs(amount*100-Math.round(amount*100))>0.00001)
      return reply("mobile_close_invalid",422);
    if(shift.opened_by!==s.user_id) return reply("mobile_close_owner_required",403);
    const db=getPrimarySupabaseServiceClient();
    const identity=await db.from("shifts").select("id,metadata,opening_cash")
      .eq("id",shift.id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id)
      .eq("device_code",s.device_code!).eq("status","open").maybeSingle();
    if(identity.error||!identity.data)return reply("mobile_close_identity_failed",503);
    const m=identity.data.metadata;
    if(m?.opened_via!=="mobile_counter_pilot"||m.session_id!==s.id)
      return reply("mobile_close_identity_mismatch",409);
    // Any order, including cancelled or pending, requires full reconciliation.
    const orders=await db.from("orders").select("id",{count:"exact",head:true})
      .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("shift_id",shift.id);
    if(orders.error||orders.count===null)return reply("mobile_close_orders_unavailable",503);
    if(orders.count!==0)return reply("mobile_close_financial_reconciliation_required",409);
    const opening=Number(identity.data.opening_cash);
    if(identity.data.opening_cash===null||!Number.isFinite(opening)||
      Math.round(opening*100)!==Math.round(amount*100))return reply("mobile_close_cash_mismatch",409);
    const closed=await db.from("shifts").update({status:"closed",closed_at:new Date().toISOString(),
      closed_by:s.user_id,closing_cash:amount,expected_cash:opening,actual_cash:amount,
      metadata:{...m,closed_via:"mobile_counter_empty_shift_pilot",pos_session_id:s.id}})
      .eq("id",shift.id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id)
      .eq("device_code",s.device_code!).eq("opened_by",s.user_id).eq("status","open")
      .select("id").maybeSingle();
    if(closed.error||!closed.data)return reply("mobile_close_conflict",409);
    const unbind=await db.from("pos_sessions").update({shift_id:null})
      .eq("id",s.id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id)
      .eq("device_id",s.device_id!).eq("shift_id",shift.id).select("id").maybeSingle();
    if(unbind.error||!unbind.data)return reply("mobile_close_binding_recovery_required",503);
    updateCachedPosSessionShift(s.id,null);
    await appendAuditLog({tenantId:s.tenant_id,branchId:s.branch_id,actorUserId:s.user_id,
      actorRole:"staff",action:"pos_shift_closed",targetTable:"shifts",targetId:shift.id,
      metadata:{source:"mobile_counter_empty_shift_pilot",closing_cash:amount,device_code:s.device_code}});
    return NextResponse.json({data:{shift_open:false,checkout_enabled:false},error:null},
      {headers:{"Cache-Control":"private, no-store"}});
  } catch(error) {
    if(error instanceof PosGuardError||error instanceof FeatureGateError)return reply(error.code,error.status);
    return reply("mobile_close_unavailable",503);
  }
}
