import { fail,ok } from "@/lib/http";
import { PosGuardError,requirePermission,requirePosSession } from "@/lib/pos-session-guard";
import { isPos118ExpenseDetailsValid } from "@/lib/pos/pos118-shift-feature-policy";
import { assertPos118FeatureSession,pos118ExpenseOperation,pos118ReceiptSetting } from "@/lib/server/pos118-shift-features";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function denied(error:unknown){return error instanceof PosGuardError?fail(error.code,error.message,error.status):fail("pos118_feature_unavailable","ระบบยังไม่พร้อม กรุณาตรวจสอบอีกครั้ง",503);}
export async function GET(request:Request){
  try{
    const scope=await requirePosSession();requirePermission(scope,"shift:join");assertPos118FeatureSession(scope.session);
    const query=new URL(request.url).searchParams;
    const can_manage=scope.session.role==="owner"||scope.session.role==="manager";
    if(query.get("view")==="receipt"){
      if(!can_manage)return fail("forbidden","Owner/manager only.",403);
      return ok({mode:await pos118ReceiptSetting(scope.session),can_manage});
    }
    const shiftId=query.get("shift_id");
    if(shiftId&&!uuid.test(shiftId))return fail("invalid_shift","Invalid shift.",422);
    if(query.get("view")==="expense")return ok({expense:await pos118ExpenseOperation(scope.session,{action:"read",shiftId}),can_manage});
    const [expense,mode]=await Promise.all([pos118ExpenseOperation(scope.session,{action:"read",shiftId}),pos118ReceiptSetting(scope.session)]);
    return ok({expense,mode,can_manage:scope.session.role==="owner"||scope.session.role==="manager"});
  }catch(error){return denied(error);}
}
export async function POST(request:Request){
  try{
    const scope=await requirePosSession();requirePermission(scope,"shift:join");assertPos118FeatureSession(scope.session);
    const body=await request.json().catch(()=>null);
    if(body?.action==="receipt_mode"){
      if(scope.session.role!=="owner"&&scope.session.role!=="manager")return fail("forbidden","Owner/manager only.",403);
      if(body.mode!=="automatic"&&body.mode!=="manual")return fail("invalid_mode","Invalid receipt mode.",422);
      return ok({mode:await pos118ReceiptSetting(scope.session,body.mode)});
    }
    if((body?.action!=="add"&&body?.action!=="void"&&body?.action!=="edit")||typeof body.shift_id!=="string"||!uuid.test(body.shift_id)||typeof body.id!=="string"||!uuid.test(body.id))return fail("invalid_expense","Invalid expense request.",422);
    if((body.action==="add"||body.action==="edit")&&!isPos118ExpenseDetailsValid(body.detail,body.quantity,body.amount))
      return fail("invalid_expense","รายละเอียด จำนวน และยอดรายจ่ายไม่ถูกต้อง",422);
    if(body.action==="edit"){
      if(scope.session.role!=="owner"&&scope.session.role!=="manager")return fail("forbidden","ต้องใช้สิทธิ์เจ้าของร้าน/ผู้จัดการ",403);
      if(typeof body.replacement_id!=="string"||!uuid.test(body.replacement_id)||body.id.toLowerCase()===body.replacement_id.toLowerCase()||
        typeof body.reason!=="string"||!body.reason.trim()||body.reason.trim().length>96)
        return fail("invalid_expense","ข้อมูลหรือเหตุผลการแก้ไขไม่ถูกต้อง",422);
    }
    if(body.action==="void"&&(scope.session.role!=="owner"&&scope.session.role!=="manager"||typeof body.reason!=="string"||!body.reason.trim()||body.reason.trim().length>160))
      return fail("invalid_void","ต้องใช้สิทธิ์เจ้าของร้าน/ผู้จัดการและระบุเหตุผล",403);
    return ok({expense:await pos118ExpenseOperation(scope.session,{action:body.action,shiftId:body.shift_id,id:body.id,
      replacementId:body.action==="edit"?body.replacement_id:null,detail:body.action!=="void"?body.detail:null,
      quantity:body.action!=="void"?body.quantity:null,amount:body.action!=="void"?body.amount:null,reason:body.action!=="add"?body.reason:null})});
  }catch(error){return denied(error);}
}
