import { NextResponse } from "next/server";
import { requireMobileCounterPilot } from "@/lib/server/mobile-counter-pilot-guard";
import { PosGuardError } from "@/lib/pos-session-guard";
import { FeatureGateError } from "@/lib/feature-gate";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { resolveBranchProducts } from "@/lib/services/pos-sales-mvp-service";
import { strictLiveRwRule } from "@/lib/retail-wholesale/live-checkout";
import { mobileRwRule } from "@/lib/retail-wholesale/mobile-legacy-quote";

export const dynamic = "force-dynamic";
function reply(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

/** Catalog preview only. No checkout, stock mutation or admin access. */
export async function GET(request: Request) {
  try {
    if (process.env.MOBILE_COUNTER_ONLY_DEPLOYMENT !== "true" ||
        !process.env.MOBILE_COUNTER_LOGIN_ORIGIN ||
        new URL(request.url).origin !== process.env.MOBILE_COUNTER_LOGIN_ORIGIN.trim()) {
      return reply({ error: { code: "mobile_counter_deployment_denied" } }, 403);
    }
    const { scope } = await requireMobileCounterPilot();
    const s = scope.session;
    const device = await getPrimarySupabaseServiceClient().from("branch_devices")
      .select("id,device_code,status,is_active,metadata")
      .eq("tenant_id", s.tenant_id).eq("branch_id", s.branch_id)
      .eq("id", s.device_id!).maybeSingle();
    if (device.error) return reply({ error: { code: "device_verification_unavailable" } }, 503);
    if (!device.data || device.data.is_active !== true || device.data.status !== "active" ||
        device.data.device_code !== s.device_code || device.data.metadata?.mobile_counter !== true) {
      return reply({ error: { code: "mobile_counter_device_denied" } }, 403);
    }
    const result = await resolveBranchProducts({ tenantId: s.tenant_id, branchId: s.branch_id });
    if (result.error) return reply({ error: { code: "catalog_unavailable" } }, 503);
    // Read only the displayed product IDs, in bounded batches; never expose raw metadata.
    const rules = new Map<string, ReturnType<typeof mobileRwRule>>();
    const wholesaleReady = new Set<string>();
    const ids = result.products.map(p => p.id);
    for(let i=0;i<ids.length;i+=100){
      const rows=await getPrimarySupabaseServiceClient().from("products")
        .select("id,sku,name,price,metadata,updated_at").eq("tenant_id",s.tenant_id)
        .eq("branch_id",s.branch_id).eq("is_active",true).in("id",ids.slice(i,i+100));
      if(rows.error)return reply({error:{code:"catalog_unavailable"}},503);
      for(const row of rows.data??[]){
        try{const rule=mobileRwRule(row);rules.set(rule.id,rule);try{strictLiveRwRule(row);wholesaleReady.add(rule.id);}catch{/* Retail only until verified wholesale rules exist. */}}catch{/* Unconfigured products remain visible but not quotable. */}
      }
    }
    return reply({ data: { checkout_enabled: false, quote_enabled:process.env.MOBILE_COUNTER_RW_QUOTE_ENABLED==="true", products: result.products.map(p => {
      const rule=rules.get(p.id);
      return {id:p.id,name:p.name,sku:p.sku,category:p.category,reference_price:p.price,
        revision:rule?.revision??null,wholesale_ready:wholesaleReady.has(p.id),units:rule?["piece",...(rule.pack?["pack"]:[]),...(rule.carton?["carton"]:[])]:[]};
    }) } });
  } catch (e) {
    if (e instanceof PosGuardError || e instanceof FeatureGateError) {
      return reply({ error: { code: e.code } }, e.status);
    }
    return reply({ error: { code: "mobile_counter_unavailable" } }, 503);
  }
}
