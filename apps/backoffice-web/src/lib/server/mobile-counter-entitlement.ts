import "server-only";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { FeatureGateError } from "@/lib/feature-gate";
import { mobileCounterContractAllowed, mobileCounterTrialAllowed } from "@/lib/mobile-counter-trial-policy";

/** Explicit contract opt-in for the mobile web pilot; native app plan flags remain unchanged.
 * A separate trial grant cannot make a paid settlement or enable the write RPC.
 */
export async function requireMobileCounterEntitlement(tenantId: string, branchId: string) {
  const db = getPrimarySupabaseServiceClient();
  const result = await db.from("tenant_subscription_contracts")
    .select("status,ended_at,amount_per_cycle,metadata")
    .eq("tenant_id",tenantId).order("created_at",{ascending:false}).limit(1).maybeSingle();
  if(result.error) throw new FeatureGateError("mobile_entitlement_unavailable","Unable to verify mobile entitlement.",503);
  const contract=result.data;
  const denied=()=>new FeatureGateError("mobile_entitlement_denied","Mobile web counter is not explicitly enabled for this branch.",403);
  if(!mobileCounterContractAllowed(contract,branchId,Date.now())) throw denied();
  if(contract?.status==="trial") {
    const [life,runtime]=await Promise.all([
      db.from("tenant_data_lifecycle").select("lifecycle_status,data_home,desired_data_home,migration_status,access_locked,lock_reason,trial_expires_at,payment_review_status").eq("tenant_id",tenantId).maybeSingle(),
      db.from("tenant_subscription_runtime").select("lifecycle_status,access_locked,lock_reason,expires_at").eq("tenant_id",tenantId).maybeSingle()
    ]);
    if(life.error||runtime.error) throw new FeatureGateError("mobile_entitlement_unavailable","Unable to verify mobile trial entitlement.",503);
    if(!mobileCounterTrialAllowed(contract,branchId,life.data,runtime.data,Date.now())) throw denied();
  }
}
