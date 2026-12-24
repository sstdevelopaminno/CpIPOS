// Scoped draft integration. Requires the separate source-only SQL candidate
// and independent flags. No legacy fallback, no price bypass, no other tenant.
import type { AuthContext } from "@/lib/auth-context";
import { FeatureGateError, requireTenantFeature } from "@/lib/feature-gate";
import { fail, ok } from "@/lib/http";
import { invalidatePosScopeRuntimeCaches } from "@/lib/pos-cache-invalidation";
import { getDevicePolicyBlockMessage, loadPosRuntimeDevicePolicyForSession } from "@/lib/pos-device-status";
import { POS_GUARDS } from "@/lib/pos-resilience";
import { PosGuardError, requireActiveShift, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import {
  buildPos118AtomicOrderRpcArgs, buildPos118RecoveryRpcArgs, mapPos118AtomicOrderError,
  parsePos118AtomicReceipt, parsePos118PortionOrderRequest, pos118AtomicOrderAllowed,
} from "@/lib/pos/pos118-ingredient-rate-policy";
import { checkRwLegacyWriteFence } from "@/lib/server/rw-legacy-write-fence";
import { queueMissingKitchenPrintJobsForOrder } from "@/lib/services/kitchen-routing-service";
import { invalidatePosSalesListCacheForScope } from "@/lib/services/pos-sales-list-service";
import { calculateTaxBreakdown, loadTaxSettings } from "@/lib/services/pos-settings-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";
const MAX_BODY_BYTES = 96 * 1024;
type Receipt = ReturnType<typeof parsePos118AtomicReceipt>;

function atomicFailure(message:string) {
  const mapped=mapPos118AtomicOrderError(message);
  return fail(mapped.code,mapped.message,mapped.status);
}

export async function POST(req:Request) {
  // No individually-enabled quote or admin configuration can turn on commits.
  const flags={atomicEnabled:process.env.POS118_INGREDIENT_ATOMIC_ORDER_ENABLED,
    quoteEnabled:process.env.POS118_INGREDIENT_QUOTE_ENABLED};
  if (flags.atomicEnabled!=="true" || flags.quoteEnabled!=="true" || process.env.POS118_INGREDIENT_LIFECYCLE_ENABLED!=="true") {
    return fail("ingredient_order_unreleased","Ingredient order checkout is not released.",403);
  }
  if (req.headers.get("origin")!==new URL(req.url).origin ||
      req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json") {
    return fail("origin_forbidden","Same-origin JSON required.",403);
  }
  let committedOrUnknown=false;
  try {
    const scope=await requirePosSession();
    const session=scope.session;
    if (!pos118AtomicOrderAllowed(session,flags.atomicEnabled,flags.quoteEnabled)) {
      return atomicFailure("PORTION_SCOPE_FORBIDDEN");
    }
    requirePermission(scope,"sales:enter");
    requirePermission(scope,"sale:create");
    await requireTenantFeature(session.tenant_id,"core_pos_sales",session.branch_id);
    const fence=await checkRwLegacyWriteFence(session.tenant_id,session.branch_id);
    if(fence)return fail(fence.code,fence.message,fence.status);
    const device=await loadPosRuntimeDevicePolicyForSession(session);
    if(device.block_sales)return fail(device.reason_code??"pos_device_unavailable",getDevicePolicyBlockMessage(device),423);
    const {shift}=await requireActiveShift(scope);
    // The generic helper can discover a fallback shift; this path may not.
    if(shift.id!==session.shift_id)return fail("shift_not_open","Current authenticated shift required.",409);

    let input:ReturnType<typeof parsePos118PortionOrderRequest>;
    try {
      const lengthHeader=req.headers.get("content-length");
      if(lengthHeader!==null && (!/^\d+$/.test(lengthHeader)||Number(lengthHeader)>MAX_BODY_BYTES)) {
        return fail("ingredient_order_too_large","Ingredient order request is too large.",413);
      }
      const raw=await req.text();
      if(new TextEncoder().encode(raw).length>MAX_BODY_BYTES) {
        return fail("ingredient_order_too_large","Ingredient order request is too large.",413);
      }
      input=parsePos118PortionOrderRequest(JSON.parse(raw),req.headers.get("x-idempotency-key"));
    } catch { return fail("invalid_ingredient_order","Invalid ingredient order request.",422); }

    const auth:AuthContext={userId:session.user_id,tenantId:session.tenant_id,branchId:session.branch_id,
      branchRole:session.role==="owner"||session.role==="manager"?session.role:"staff",platformRole:"tenant_user"};
    const db=getSupabaseServiceClient();
    const recoveryArgs=buildPos118RecoveryRpcArgs(session,input,flags);

    // A recorded result is validated using the ORIGINAL request. Do not
    // reject a committed bill just because the current tax or table changed.
    async function recover():Promise<{receipt:Receipt|null;error:string|null}> {
      try {
        const result=await db.rpc("pos118_recover_portion_dine_in_v1",recoveryArgs);
        if(result.error)return {receipt:null,error:result.error.message};
        if(result.data===null)return {receipt:null,error:null};
        const receipt=parsePos118AtomicReceipt(result.data,input);
        if(!receipt.duplicate_request)return {receipt:null,error:"PORTION_RECEIPT_MISMATCH"};
        return {receipt,error:null};
      } catch { return {receipt:null,error:"PORTION_RECOVERY_UNAVAILABLE"}; }
    }
    function reply(receipt:Receipt) {
      invalidatePosScopeRuntimeCaches({tenantId:session.tenant_id,branchId:session.branch_id});
      invalidatePosSalesListCacheForScope({tenantId:session.tenant_id,branchId:session.branch_id});
      return ok(receipt,receipt.duplicate_request||input.orderId!==null?200:201);
    }
    const prior=await recover();
    if(prior.error)return atomicFailure(prior.error);
    if(prior.receipt)return reply(prior.receipt);

    // The canonical order queue guard still applies to a new bill. The RPC
    // serializes table/stock/idempotency writes and verifies the table state.
    if(input.orderId===null){
      const queue=await db.from("orders").select("id",{count:"exact",head:true})
        .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("status","queued");
      if(queue.error)return fail("ingredient_order_unavailable","Order queue could not be verified.",503);
      if((queue.count??0)>=POS_GUARDS.orderQueueHardLimit){
        const again=await recover();
        if(again.error)return atomicFailure(again.error);
        if(again.receipt)return reply(again.receipt);
        return fail("order_queue_overloaded","Order queue is full; complete or cancel some bills first.",429);
      }
    }
    const tax=calculateTaxBreakdown((input.subtotalSatang-input.discountSatang)/100,await loadTaxSettings(auth));
    let args:ReturnType<typeof buildPos118AtomicOrderRpcArgs>;
    try{args=buildPos118AtomicOrderRpcArgs(session,input,tax,flags);}
    catch(error){
      const again=await recover();
      if(again.error)return atomicFailure(again.error);
      if(again.receipt)return reply(again.receipt);
      return atomicFailure(error instanceof Error?error.message:"PORTION_TOTAL_CHANGED");
    }

    // This is the ONLY mutation path. Never switch to create_pos_order_tx,
    // replace_queued_dine_in_order_tx, or direct table writes if it errors.
    committedOrUnknown=true;
    let result:{data:unknown;error:{message:string}|null};
    try { result=await db.rpc("pos118_commit_portion_dine_in_v1",args); }
    catch { result={data:null,error:{message:"PORTION_COMMIT_UNCERTAIN"}}; }
    let receipt:Receipt|null=null;
    if(!result.error){
      try{receipt=parsePos118AtomicReceipt(result.data,input);}catch{/* An invalid response may follow a successful commit. */}
    }
    if(!receipt){
      const again=await recover();
      if(again.receipt)return reply(again.receipt);
      // Preserve a deterministic business error only after recovery was
      // verified empty. Otherwise the cashier must retry the original key.
      if(again.error)return atomicFailure(again.error);
      return atomicFailure(result.error?.message??"PORTION_RECEIPT_MISMATCH");
    }
    if(!receipt.duplicate_request){
      // Canonical kitchen events are committed atomically in SQL. Printing
      // recovery is best effort after commit, never another order mutation.
      try{
        await queueMissingKitchenPrintJobsForOrder({auth,orderId:receipt.id,runtimeDeviceCode:session.device_code,session});
      }catch{
        console.warn("[pos118-portions] kitchen print recovery requires review",{orderId:receipt.id});
      }
    }
    return reply(receipt);
  } catch(error) {
    if(committedOrUnknown)return atomicFailure("PORTION_COMMIT_UNCERTAIN");
    if(error instanceof FeatureGateError)return fail(error.code,error.message,error.status);
    if(error instanceof PosGuardError)return fail(error.code,error.message,error.status);
    return atomicFailure("PORTION_ORDER_UNAVAILABLE");
  }
}
