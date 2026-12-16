import "server-only";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { FeatureGateError } from "@/lib/feature-gate";

/** Explicit contract opt-in for the mobile web pilot; native app plan flags remain unchanged.
 * Never infer an entitlement from a CUSTOM package or a registered terminal alone.
 */
export async function requireMobileCounterEntitlement(tenantId: string, branchId: string) {
  const db = getPrimarySupabaseServiceClient();
  const result = await db.from("tenant_subscription_contracts")
    .select("status,ended_at,metadata")
    .eq("tenant_id",tenantId).order("created_at",{ascending:false}).limit(1).maybeSingle();
  if(result.error) throw new FeatureGateError("mobile_entitlement_unavailable","Unable to verify mobile entitlement.",503);
  const contract=result.data;
  const grant=contract?.metadata?.mobile_counter_pilot;
  if(!contract || !["active","trial"].includes(contract.status) ||
    (contract.ended_at && !(Date.parse(contract.ended_at)>Date.now())) ||
    grant?.enabled!==true || !Array.isArray(grant.branch_ids) || !grant.branch_ids.includes(branchId)) {
    throw new FeatureGateError("mobile_entitlement_denied","Mobile web counter is not explicitly enabled for this branch.",403);
  }
}
