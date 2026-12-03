import {fail,ok} from "@/lib/http";
import {PosGuardError,requirePermission,requirePosSession} from "@/lib/pos-session-guard";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {getTenantPosCurrencyCode} from "@/lib/server/custom-pos-currency";
import {requireOpticalFinanceModule} from "@/lib/server/optical-finance-policy";

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// Read-only positive proof. No record is NOT proof that a request did not commit.
export async function POST(request:Request){
 try{
  const origin=request.headers.get("origin");
  if(!origin||new URL(origin).origin!==new URL(request.url).origin)
    return fail("optical_origin_denied","Invalid recovery origin.",403);
  if(!request.headers.get("content-type")?.toLowerCase().includes("application/json"))
    return fail("optical_payment_content_type","JSON required.",415);
  const scope=await requirePosSession();
  requirePermission(scope,"sale:create");
  requirePermission(scope,"receipts:view");
  const {tenant_id:tenantId,branch_id:branchId,device_code:deviceCode,user_id:actor,role}=scope.session;
  if(!deviceCode||await getTenantPosCurrencyCode(tenantId)!=="LAK"||
    !await requireOpticalFinanceModule(tenantId,"optical_work_orders")||
    !await requireOpticalFinanceModule(tenantId,"optical_deposit"))
    return fail("optical_recovery_not_allowed","Optical recovery scope required.",403);
  const body=await request.json().catch(()=>null) as {order_request_id?:string;payment_request_id?:string}|null;
  if(!body||typeof body.order_request_id!=="string"||typeof body.payment_request_id!=="string"||
    !uuid.test(body.order_request_id)||!uuid.test(body.payment_request_id)||body.order_request_id===body.payment_request_id)
    return fail("optical_recovery_invalid","Invalid recovery identity.",422);
  const db=getSupabaseServiceClient();
  const {data:order,error:orderError}=await db.from("optical_work_orders")
    .select("id,seller_id,status,currency_code,total_amount,paid_total")
    .eq("tenant_id",tenantId).eq("branch_id",branchId).eq("request_id",body.order_request_id).maybeSingle();
  if(orderError)return fail("optical_recovery_unavailable","Unable to verify original order.",503);
  const unresolved=()=>fail("optical_recovery_unresolved","No conclusive payment proof. Keep the original reservation and contact IT.",409);
  if(!order||order.status==="cancelled"||order.currency_code!=="LAK")return unresolved();
  const {data:payment,error:paymentError}=await db.from("optical_payment_ledger")
    .select("id,shift_id,received_by,currency_code,method,amount,cumulative_paid")
    .eq("tenant_id",tenantId).eq("branch_id",branchId).eq("work_order_id",order.id)
    .eq("request_id",body.payment_request_id).maybeSingle();
  if(paymentError)return fail("optical_recovery_unavailable","Unable to verify original payment.",503);
  if(!payment||payment.currency_code!=="LAK"||!["cash","bank_transfer"].includes(payment.method))return unresolved();
  if(role!=="owner"&&role!=="manager"&&(order.seller_id!==actor||payment.received_by!==actor))
    return fail("optical_recovery_scope_denied","Recovery is not authorized.",403);
  const {data:shift,error:shiftError}=await db.from("shifts").select("device_code")
    .eq("id",payment.shift_id).eq("tenant_id",tenantId).eq("branch_id",branchId).maybeSingle();
  if(shiftError)return fail("optical_recovery_unavailable","Unable to verify original device.",503);
  if(!shift||shift.device_code!==deviceCode)return unresolved();
  const amount=Number(payment.amount),cumulative=Number(payment.cumulative_paid),total=Number(order.total_amount),paid=Number(order.paid_total);
  if(![amount,cumulative,total,paid].every(Number.isSafeInteger)||amount<=0||cumulative!==amount||paid<amount||paid>total)return unresolved();
  const response=ok({work_order_id:order.id,payment_id:payment.id,initial_amount:amount,
    payment_method:payment.method,order_total:total,paid_total:paid,remaining_amount:total-paid});
  response.headers.set("Cache-Control","private, no-store");
  return response;
 }catch(error){
  if(error instanceof PosGuardError)return fail(error.code,error.message,error.status);
  return fail("optical_recovery_unavailable","Unable to verify original deposit.",503);
 }
}
