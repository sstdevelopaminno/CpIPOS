import "server-only";
import type { AuthContext } from "@/lib/auth-context";
import { PosGuardError, type PosSessionRow } from "@/lib/pos-session-guard";
import { isHuaPos118ShiftReplacementScope } from "@/lib/printing/hua-pos118-shift-open-scope";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";

export type ReceiptDecision = { mode: "automatic" | "manual"; method:"cash"|"bank_transfer"; cash_received:number|null; change_amount:number|null };
export type ReceiptModeResult = "automatic" | "manual" | "unavailable" | null;
export function pos118FeatureAuth(session:PosSessionRow):AuthContext {
  return {platformRole:"tenant_user",tenantId:session.tenant_id,branchId:session.branch_id,userId:session.user_id,
    branchRole:session.role==="owner"?"owner":session.role==="manager"?"manager":session.role==="staff"?"staff":null};
}
export function isPos118FeatureSession(session:PosSessionRow) {
  return isHuaPos118ShiftReplacementScope(pos118FeatureAuth(session),session,session.device_code);
}
export function assertPos118FeatureSession(session:PosSessionRow) {
  if (!isPos118FeatureSession(session)) throw new PosGuardError("pos118_feature_scope_denied","Feature not available for this session.",403);
}
export async function pos118ReceiptSetting(session:PosSessionRow,mode:"automatic"|"manual"|null=null) {
  assertPos118FeatureSession(session);
  const {data,error}=await getPrimarySupabaseServiceClient().rpc("pos118_receipt_mode_v1",{p_session:session.id,p_mode:mode});
  if(error || (data!=="automatic"&&data!=="manual")) throw new PosGuardError("pos118_setting_unavailable","ไม่สามารถยืนยันการตั้งค่าพิมพ์ใบเสร็จ",503);
  return data as "automatic"|"manual";
}
export async function pos118ExpenseOperation(session:PosSessionRow,args:{shiftId?:string|null;action:"read"|"add"|"void"|"edit";id?:string|null;replacementId?:string|null;detail?:string|null;quantity?:string|null;amount?:string|null;reason?:string|null}) {
  assertPos118FeatureSession(session);
  const client=getPrimarySupabaseServiceClient();
  const {data,error}=args.action==="edit"
    ? await client.rpc("pos118_shift_expense_edit_v1",{
      p_session:session.id,p_shift:args.shiftId??null,p_id:args.id??null,p_replacement_id:args.replacementId??null,
      p_detail:args.detail??null,p_quantity:args.quantity??null,p_amount:args.amount??null,p_reason:args.reason??null
    })
    : await client.rpc("pos118_shift_expenses_v1",{
      p_session:session.id,p_shift:args.shiftId??null,p_action:args.action,p_id:args.id??null,p_detail:args.detail??null,
      p_quantity:args.quantity??null,p_amount:args.amount??null,p_reason:args.reason??null
    });
  if(error){ const code=error.message.match(/POS118_[A-Z_]+/)?.[0]; throw new PosGuardError(code??"pos118_expense_unavailable",
    code?"ไม่สามารถบันทึกหรืออ่านรายจ่ายกะนี้ได้ กรุณาตรวจสอบกะและสิทธิ์":"ระบบรายจ่ายยังไม่พร้อม กรุณาติดต่อผู้จัดการ",code?409:503); }
  return data;
}
export async function pos118ReceiptDecision(session:PosSessionRow,orderId:string,action:"resolve"|"read"|"claim",received:number|null=null,change:number|null=null):Promise<ReceiptDecision|null> {
  assertPos118FeatureSession(session);
  const {data,error}=await getPrimarySupabaseServiceClient().rpc("pos118_receipt_decision_v1",{
    p_session:session.id,p_order:orderId,p_action:action,p_received:received,p_change:change
  });
  if(error)throw new PosGuardError("pos118_receipt_decision_unavailable","ไม่สามารถยืนยันสิทธิ์หรือสถานะใบเสร็จ กรุณาตรวจสอบก่อนสั่งพิมพ์ใหม่",409);
  if(data===null)return null;
  if(!["automatic","manual"].includes(data?.mode)||!["cash","bank_transfer"].includes(data?.method))throw new Error("pos118_receipt_decision_invalid");
  return data as ReceiptDecision;
}
/** No query or behavior change for other tenants. A failed scoped lookup never
 * authorizes automatic printing and never reverses a committed payment. */
export async function resolvePos118PaidReceiptMode(session:PosSessionRow,orderId:string,duplicate:boolean,received:number|null,change:number|null):Promise<ReceiptModeResult> {
  if(!isPos118FeatureSession(session))return null;
  try{return (await pos118ReceiptDecision(session,orderId,duplicate?"read":"resolve",received,change))?.mode??"unavailable";}
  catch{return "unavailable";}
}
