import {NextResponse} from "next/server";
import {requirePosSession,requireActiveShift,requirePermission,PosGuardError,withPosSessionCookie} from "@/lib/pos-session-guard";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {getOpticalShiftUiPolicy} from "@/lib/server/optical-shift-ui-policy";

export async function GET(){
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
  }catch(error){
    if(error instanceof PosGuardError)
      return NextResponse.json({data:null,error:{code:error.code,message:error.message}},{status:error.status});
    return NextResponse.json({data:null,error:{code:"optical_pending_check_failed",message:"Cannot verify pending sales."}},{status:503});
  }
}
