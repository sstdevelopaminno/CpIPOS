import "server-only";
import type {PosSessionRow} from "@/lib/pos-session-guard";
import {getPrimarySupabaseServiceClient,getSupabaseServiceClient} from "@/lib/supabase-admin";
import type {ResolvedPrinterRoute} from "./printer-routing-service";

const CORE_PACKAGES=new Set(["starter","growth","business"]);
export type CoreWindowsPrintScope={deviceCode:string;selectedPrinter:string};

/** Device code alone is insufficient: Android and Windows can share POS001.
 * Only a Windows health snapshot for the exact authenticated session is evidence. */
export async function loadCoreWindowsPrintScope(session:PosSessionRow):Promise<CoreWindowsPrintScope|null>{
  if(!session.device_id||!session.device_code)return null;
  const db=getSupabaseServiceClient(),primary=getPrimarySupabaseServiceClient();
  const health=await db.from("pos_device_health_latest").select("runtime_version,peripheral_health,last_seen_at")
      .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id)
      .eq("pos_device_id",session.device_id).eq("pos_session_id",session.id)
      .eq("device_code",session.device_code).order("last_seen_at",{ascending:false}).limit(1).maybeSingle();
  if(health.error)throw new Error("windows_core_print_scope_unavailable");
  if(!String(health.data?.runtime_version??"").startsWith("cpipos-windows-native-bridge-"))return null;
  const contracts=await primary.from("tenant_subscription_contracts").select("package_id,ended_at")
      .eq("tenant_id",session.tenant_id).in("status",["active","trial"]).limit(5);
  if(contracts.error)throw new Error("windows_core_print_scope_unavailable");
  const active=(contracts.data??[]).filter(c=>!c.ended_at||Date.parse(c.ended_at)>Date.now());
  if(active.length!==1)return null;
  const pkg=await primary.from("subscription_packages").select("code").eq("id",active[0].package_id).maybeSingle();
  if(pkg.error)throw new Error("windows_core_package_unavailable");
  if(!CORE_PACKAGES.has(String(pkg.data?.code??"").toLowerCase()))return null;
  const peripheral=health.data?.peripheral_health as Record<string,unknown>|null;
  const selectedPrinter=typeof peripheral?.selected_printer==="string"?peripheral.selected_printer.trim():"";
  // Do not use an unbound fallback if the authenticated Windows printer is unavailable.
  if(peripheral?.selected_printer_valid!==true||!selectedPrinter)throw new Error("windows_core_printer_not_ready");
  return {deviceCode:session.device_code,selectedPrinter};
}

/** Main POS sales receipts need one explicitly bound local Windows route, not
 * both a legacy generic LOCAL_BRIDGE and its Windows-agent alias. Keep other
 * platforms and specialist packages unchanged. Reject ambiguity rather than guessing. */
export function selectCoreWindowsReceiptRoute(routes:ResolvedPrinterRoute[],scope:CoreWindowsPrintScope):ResolvedPrinterRoute[]{
  const matches=routes.filter(route=>{
    const meta=route.printer.metadata as Record<string,unknown>|null;
    return route.printer.enabled&&route.printer.printer_role==="receipt"&&
      meta?.target_runtime==="windows_native"&&
      String(meta.windows_device_code??"").trim().toUpperCase()===scope.deviceCode.trim().toUpperCase();
  });
  const unique=[...new Map(matches.map(route=>[route.printer.id,route])).values()];
  if(unique.length!==1)throw new Error(unique.length?"windows_core_receipt_route_ambiguous":"windows_core_receipt_route_unassigned");
  return unique;
}
