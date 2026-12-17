import { NextResponse } from "next/server";
import { requireMobileCounterSession } from "@/lib/server/mobile-counter-pilot-guard";
import { PosGuardError, requirePermission, updateCachedPosSessionShift, withPosSessionCookie } from "@/lib/pos-session-guard";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { getOpticalShiftUiPolicy } from "@/lib/server/optical-shift-ui-policy";
import { isAuthorizedRecyclingTenant } from "@/lib/server/recycling-pos-service";
import { mobileCounterShiftOwned } from "@/lib/mobile-counter-shift-identity";
import { appendAuditLog } from "@/lib/audit-log";

export const dynamic = "force-dynamic";
function fail(code: string, status: number) {
  return NextResponse.json({data:null,error:{code}}, {status,headers:{"Cache-Control":"private, no-store"}});
}

/** Dedicated pilot only. No branch-only fallback, no main printer routing. */
export async function POST(request: Request) {
  try {
    const origin = process.env.MOBILE_COUNTER_LOGIN_ORIGIN?.trim();
    if (process.env.MOBILE_COUNTER_ONLY_DEPLOYMENT !== "true" ||
        process.env.MOBILE_COUNTER_SHIFT_ENABLED !== "true" || !origin ||
        new URL(request.url).origin !== origin || request.headers.get("origin") !== origin)
      return fail("mobile_shift_not_released",403);
    const {scope} = await requireMobileCounterSession();
    requirePermission(scope,"shift:open");
    const s = scope.session;
    const body = await request.json().catch(()=>null);
    const amount = body?.opening_cash;
    if (!body || Object.keys(body).some(k=>k!=="opening_cash") ||
        typeof amount !== "number" || !Number.isFinite(amount) || amount<0 ||
        amount>99_999_999.99 || Math.abs(amount*100-Math.round(amount*100))>0.00001 ||
        !s.device_id || !s.device_code) return fail("mobile_shift_invalid",422);
    const [optical,recycling] = await Promise.all([
      getOpticalShiftUiPolicy(s.tenant_id),isAuthorizedRecyclingTenant(s.tenant_id)
    ]);
    if (optical.enabled || recycling) return fail("mobile_shift_mode_denied",403);
    const db = getPrimarySupabaseServiceClient();
    const code=s.device_code;
    const lookup=()=>db.from("shifts").select("id,status,device_code,opening_cash,opened_by,metadata")
      .eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("device_code",code)
      .eq("status","open").maybeSingle();
    let result=await lookup();
    if(result.error) return fail("mobile_shift_lookup_failed",503);
    let created=false;
    if(!result.data){
      const insert=await db.from("shifts").insert({
        tenant_id:s.tenant_id,branch_id:s.branch_id,device_code:code,
        opened_by:s.user_id,status:"open",opening_cash:amount,
        metadata:{opened_via:"mobile_counter_pilot",session_id:s.id}
      }).select("id,status,device_code,opening_cash,opened_by,metadata").single();
      if(insert.error?.code==="23505") result=await lookup();
      else {result=insert;created=!insert.error && !!insert.data;}
    }
    if(result.error || !result.data) return fail("mobile_shift_open_failed",503);
    const shift=result.data;
    if(shift.status!=="open" || !mobileCounterShiftOwned(shift,s)) return fail("mobile_shift_mismatch",409);
    if(created) await appendAuditLog({
      tenantId:s.tenant_id,branchId:s.branch_id,actorUserId:s.user_id,actorRole:"staff",
      action:"pos_shift_opened",targetTable:"shifts",targetId:shift.id,
      metadata:{opening_cash:amount,device_code:code,pos_session_id:s.id,source:"mobile_counter_pilot"}
    });
    const bound=await db.from("pos_sessions").update({shift_id:shift.id})
      .eq("id",s.id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id)
      .eq("device_id",s.device_id).eq("device_code",code).eq("user_id",s.user_id)
      .eq("status","active").is("revoked_at",null).gt("expires_at",new Date().toISOString()).select("id").maybeSingle();
    if(bound.error||!bound.data) return fail("mobile_shift_binding_failed",409);
    updateCachedPosSessionShift(s.id,shift.id);
    const response=NextResponse.json({data:{shift_open:true,reused_existing_shift:!created},error:null},
      {status:created?201:200,headers:{"Cache-Control":"private, no-store"}});
    return withPosSessionCookie(response,s.id);
  } catch(error) {
    if(error instanceof PosGuardError) return fail(error.code,error.status);
    return fail("mobile_shift_unavailable",503);
  }
}
