import {NextResponse} from "next/server";
import {requirePosSession,requirePermission,requireActiveShift,PosGuardError,withPosSessionCookie} from "@/lib/pos-session-guard";
import {getOpticalShiftUiPolicy} from "@/lib/server/optical-shift-ui-policy";
import {readOpticalShiftReconciliation} from "@/lib/server/optical-shift-reconciliation";
export async function GET(){
 try{
  const scope=await requirePosSession();requirePermission(scope,"shift:close");
  const {shift}=await requireActiveShift(scope);
  if(!["owner","manager","accountant"].includes(scope.session.role)&&shift.opened_by!==scope.session.user_id)
   return NextResponse.json({data:null,error:{code:"shift_close_forbidden",message:"ไม่มีสิทธิ์ตรวจสอบกะนี้"}},{status:403});
  if(!(await getOpticalShiftUiPolicy(scope.session.tenant_id)).enabled)
   return NextResponse.json({data:null,error:{code:"optical_not_enabled",message:"Optical is not enabled"}},{status:403});
  const data=await readOpticalShiftReconciliation(scope.session.tenant_id,scope.session.branch_id,shift.id);
  const response=NextResponse.json({data,error:null});response.headers.set("Cache-Control","private, no-store");
  return withPosSessionCookie(response,scope.session.id);
 }catch(e){
  if(e instanceof PosGuardError)return NextResponse.json({data:null,error:{code:e.code,message:e.message}},{status:e.status});
  return NextResponse.json({data:null,error:{code:"optical_shift_reconciliation_unavailable",message:"ตรวจสอบยอดกะไม่ได้ กรุณาลองใหม่หรือติดต่อผู้จัดการร้าน"}},{status:503});
 }
}
