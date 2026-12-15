import "server-only";
import { getCustomPosStockUiMode } from "./custom-stock-ui-policy";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";

/** Explicit IT-managed mobile entitlement; missing or ambiguous grants deny access. */
export async function isStockWebAppTenantEnabled(tenantId: string): Promise<boolean> {
  if (await getCustomPosStockUiMode(tenantId) !== "retail_wholesale") return false;
  const {data,error}=await getSupabaseServiceClient().from("tenant_subscription_contracts")
    .select("metadata,ended_at").eq("tenant_id",tenantId).in("status",["active","trial"]).limit(4);
  if(error || !data) return false;
  const effective=data.filter(c=>!c.ended_at||Date.parse(c.ended_at)>Date.now());
  return effective.length===1 && (effective[0].metadata as Record<string,unknown>|null)?.stock_web_app_enabled===true;
}
