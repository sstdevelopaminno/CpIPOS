import {NextResponse} from "next/server";
import {requirePosSession,requireActiveShift,requirePermission,PosGuardError,withPosSessionCookie} from "@/lib/pos-session-guard";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {getOpticalShiftUiPolicy} from "@/lib/server/optical-shift-ui-policy";
import {loadPosRuntimeDevicePolicyForSession} from "@/lib/pos-device-status";
import {invalidatePosScopeRuntimeCaches} from "@/lib/pos-cache-invalidation";
import {invalidatePosSalesListCacheForScope} from "@/lib/services/pos-sales-list-service";
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail=(code:string,message:string,status:number)=>NextResponse.json({data:null,error:{code,message}},{status});
export async function POST(req:Request){
 try{
  const origin=req.headers.get("origin");if(origin&&origin!==new URL(req.url).origin)return fail("invalid_origin","Invalid origin",403);
  const scope=await requirePosSession();requirePermission(scope,"sale:create");requirePermission(scope,"receipts:view");requirePermission(scope,"shift:close");
  const {shift}=await requireActiveShift(scope);
  if(!["owner","manager","staff"].includes(scope.session.role)||(scope.session.role==="staff"&&shift.opened_by!==scope.session.user_id))return fail("forbidden","Store cashier only",403);
  const device=await loadPosRuntimeDevicePolicyForSession(scope.session);
  if(device.block_sales)return fail("pos_device_unavailable","Device cannot accept sales",423);
  const tenantId=scope.session.tenant_id,branchId=scope.session.branch_id;
  const policy=await getOpticalShiftUiPolicy(tenantId);
  if(!policy.enabled||policy.currency!=="LAK")return fail("optical_recovery_denied","Optical LAK only",403);
  const body=await req.json().catch(()=>null) as {shift_id?:string;order_id?:string;amount?:number;confirmed_exact_cash?:boolean}|null;
  if(!body||body.shift_id!==shift.id||!uuid.test(body.order_id??"")||typeof body.amount!=="number"||!Number.isSafeInteger(body.amount)||body.amount<=0||body.confirmed_exact_cash!==true)return fail("invalid_recovery","Confirm exact cash received for the existing bill",422);
  const {data,error}=await getSupabaseServiceClient().rpc("optical_recover_existing_cash_order_v1",{p_tenant_id:tenantId,p_branch_id:branchId,p_shift_id:shift.id,p_order_id:body.order_id!,p_actor_user_id:scope.session.user_id,p_amount:body.amount});
  if(error?.message?.includes("OPTICAL_RECOVERY_SHIFT_CUTOFF"))return fail("optical_recovery_shift_cutoff","กะนี้พ้นวันทำการแล้ว กรุณาให้ผู้จัดการตรวจสอบบิลเดิมก่อนปิดกะ ห้ามรับเงินซ้ำ",409);
  if(error||data?.order_id!==body.order_id||data.status!=="completed"||Number(data.total_paid)!==body.amount)return fail("optical_recovery_unconfirmed","Payment not confirmed. Check original bill before any retry.",409);
  invalidatePosScopeRuntimeCaches({tenantId,branchId});
  invalidatePosSalesListCacheForScope({tenantId,branchId});
  const response=NextResponse.json({data,error:null});response.headers.set("Cache-Control","private, no-store");
  return withPosSessionCookie(response,scope.session.id);
 }catch(e){if(e instanceof PosGuardError)return fail(e.code,e.message,e.status);return fail("optical_recovery_unavailable","Check original bill before retrying",503);}
}
