import type { AuthContext } from "@/lib/auth-context";
import { fail, ok } from "@/lib/http";
import { requirePosSession, requirePermission, PosGuardError } from "@/lib/pos-session-guard";
import { loadPosRuntimeDevicePolicyForSession } from "@/lib/pos-device-status";
import { isPos118PrintScope, POS118_UUID } from "@/lib/printing/pos118-checkout-print-status";
import { queuePos118DirectFoodOrder, resolvePos118DirectFoodRoute } from "@/lib/pos118/direct-food-print";
import { loadPos118DirectFoodPolicy } from "@/lib/pos118/direct-food-policy";
import { foodJobCanBeReported } from "@/lib/pos118/direct-food-scope";
import { requireTenantFeature, FeatureGateError } from "@/lib/feature-gate";

async function allowed() {
  const scope=await requirePosSession();
  requirePermission(scope,"sales:enter");
  if (!isPos118PrintScope(scope.session) || scope.session.device_id!=="03af6b52-18e3-4a55-a480-8d10ba51d354") return null;
  await requireTenantFeature(scope.session.tenant_id,"core_pos_sales",scope.session.branch_id);
  const policy=await loadPosRuntimeDevicePolicyForSession(scope.session);
  if(policy.block_sales || policy.status!=="active") throw new Error("pos118_device_unavailable");
  const auth: AuthContext={userId:scope.session.user_id,tenantId:scope.session.tenant_id,branchId:scope.session.branch_id,branchRole:scope.session.role==="owner"||scope.session.role==="manager"||scope.session.role==="accountant"?scope.session.role:"staff",platformRole:"tenant_user"};
  return {auth,session:scope.session};
}
export async function GET() {
  try {
    const scope=await allowed();
    if(!scope) return ok({enabled:false,route_ready:false});
    const enabled=await loadPos118DirectFoodPolicy(scope.session);
    // A broken/unavailable route must not disable the cashier's price/kitchen policy.
    const route=enabled?await resolvePos118DirectFoodRoute(scope.auth,scope.session).catch(()=>null):null;
    return ok({enabled,route_ready:Boolean(route)});
  } catch { return fail("pos118_custom_policy_unavailable","ยังตรวจสอบการตั้งค่า POS-118 ไม่ได้",503); }
}
export async function POST(req:Request) {
  try {
    const scope=await allowed();
    if(!scope) return fail("pos118_food_scope_denied","POS-118 food slip unavailable.",403);
    const body=await req.json().catch(()=>null);
    if(!body || typeof body.order_id!=="string" || !POS118_UUID.test(body.order_id)) return fail("pos118_food_order_required","Order ID required.",422);
    const jobs=await queuePos118DirectFoodOrder({...scope,orderId:body.order_id});
    if(jobs.length!==1) return fail("pos118_food_not_queued","Direct food order was not queued.",409);
    const job=jobs[0];
    if(!foodJobCanBeReported(job.status)) return fail("pos118_food_existing_job_uncertain","มีงานพิมพ์เดิมที่ไม่สำเร็จหรือไม่ทราบผล กรุณาตรวจสอบกระดาษและคิวพิมพ์ก่อน ไม่ส่งซ้ำอัตโนมัติ",409);
    return ok({queued:true,job_ids:[job.id],status:job.status});
  } catch(error) {
    if(error instanceof PosGuardError || error instanceof FeatureGateError) return fail("pos118_food_scope_denied","POS-118 food slip unavailable.",403);
    return fail("pos118_food_confirm_failed","ไม่สามารถยืนยันคิวพิมพ์รายการอาหาร กรุณาตรวจสอบเครื่อง 49:AE แล้วลองใหม่",409);
  }
}
