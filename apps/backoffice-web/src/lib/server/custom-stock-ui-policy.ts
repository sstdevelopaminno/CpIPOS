import { isRetailWholesaleProfile } from "@/lib/retail-wholesale/profile";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";

export type CustomPosStockMode = "legacy" | "optical" | "retail" | "mixed" | "retail_wholesale";

/**
 * The CUSTOM package alone grants no Optical page. Only exactly one current
 * IT-authorized CUSTOM contract with explicit sales_modes may change the UI.
 * Missing/error/ambiguous contracts leave the existing restaurant stock page.
 */
export async function getCustomPosStockUiMode(tenantId: string, options: { strictWrite?: boolean } = {}): Promise<CustomPosStockMode> {
  const unavailable = (): CustomPosStockMode => {
    if (options.strictWrite) throw new Error("RW_CATALOG_MODE_UNAVAILABLE");
    return "legacy";
  };
  const db=getSupabaseServiceClient();
  const {data,error}=await db.from("tenant_subscription_contracts")
    .select("package_id,metadata,status,ended_at").eq("tenant_id",tenantId)
    .in("status",["active","trial"]).order("created_at",{ascending:false}).limit(4);
  if(error)return unavailable();
  const now=Date.now();
  const effective=(data??[]).filter(c=>!c.ended_at||Date.parse(c.ended_at)>now);
  // Ambiguous RW entitlement cannot be treated as a legacy write licence.
  // Strict writes fail closed before the unchanged legacy UI fallback.
  if(options.strictWrite && effective.length!==1 && effective.some(c => (c.metadata as {sales_modes?: {retail_wholesale?: unknown}} | null)?.sales_modes?.retail_wholesale === true)) return unavailable();
  if(effective.length!==1)return "legacy";
  const contract=effective[0];
  const {data:plan,error:packageError}=await db.from("subscription_packages")
    .select("code").eq("id",contract.package_id).maybeSingle();
  if(packageError||!plan)return unavailable();
  if(String(plan?.code??"").toLowerCase()!=="custom")return "legacy";
  const metadata=contract.metadata as Record<string,unknown>|null;
  const modes=(metadata?.sales_modes??{}) as Record<string,unknown>;
  if(!modes||typeof modes!=="object")return "legacy";
  if(isRetailWholesaleProfile(plan?.code,modes))return "retail_wholesale";
  if(options.strictWrite && modes.retail_wholesale===true)return unavailable();
  const optical=modes.optical_retail===true;
  const food=["takeaway","dine_in","delivery","buffet_table"].some(x=>modes[x]===true);
  const retail=modes.general_sale===true;
  if(optical&&(food||retail))return "mixed";
  if(optical)return "optical";
  if(retail&&!food)return "retail";
  return "legacy";
}

/** Explicit IT-managed mobile entitlement; missing or ambiguous grants deny access. */
export async function isStockWebAppTenantEnabled(tenantId: string): Promise<boolean> {
  if (await getCustomPosStockUiMode(tenantId) !== "retail_wholesale") return false;
  const {data,error}=await getSupabaseServiceClient().from("tenant_subscription_contracts")
    .select("metadata,ended_at").eq("tenant_id",tenantId).in("status",["active","trial"]).limit(4);
  if(error || !data) return false;
  const effective=data.filter(c=>!c.ended_at||Date.parse(c.ended_at)>Date.now());
  return effective.length===1 && (effective[0].metadata as Record<string,unknown>|null)?.stock_web_app_enabled===true;
}
