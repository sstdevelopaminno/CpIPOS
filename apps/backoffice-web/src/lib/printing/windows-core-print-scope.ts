import "server-only";
import type {PosSessionRow} from "@/lib/pos-session-guard";
import {getPrimarySupabaseServiceClient,getSupabaseServiceClient} from "@/lib/supabase-admin";
import type {ResolvedPrinterRoute} from "./printer-routing-service";

const CORE_PACKAGES=new Set(["starter","growth","business"]);
export type CoreWindowsPrintScope={deviceCode:string;selectedPrinter:string;runtimeVersion?:string};

// Only 0.2.6 has a verified persistent HTML warmup endpoint. Future runtimes
// require explicit capability verification; an older bridge stays on cold HTML.
export function supportsCoreWindowsWarmRenderer(version:unknown){return version==="cpipos-windows-native-bridge-0.2.6";}

async function isActiveCorePackage(tenantId:string){
  const primary=getPrimarySupabaseServiceClient();
  const contracts=await primary.from("tenant_subscription_contracts").select("package_id,ended_at")
    .eq("tenant_id",tenantId).in("status",["active","trial"]).limit(5);
  if(contracts.error)throw new Error("windows_core_print_scope_unavailable");
  const active=(contracts.data??[]).filter(c=>!c.ended_at||Date.parse(c.ended_at)>Date.now());
  if(active.length!==1)return false;
  const pkg=await primary.from("subscription_packages").select("code").eq("id",active[0].package_id).maybeSingle();
  if(pkg.error)throw new Error("windows_core_package_unavailable");
  return CORE_PACKAGES.has(String(pkg.data?.code??"").toLowerCase());
}

// Cache ONLY the optional renderer hint; never use it for routing or authorization.
// This avoids a repeated package lookup for every rapid empty claim.
const rendererHints=new Map<string,{until:number;pending:Promise<boolean>}>();
export function coreWindowsRendererHint(tenantId:string){
  const cached=rendererHints.get(tenantId);
  if(cached&&cached.until>Date.now())return cached.pending;
  if(rendererHints.size>=256)rendererHints.delete(rendererHints.keys().next().value!);
  const pending=isActiveCorePackage(tenantId).catch(()=>false);
  rendererHints.set(tenantId,{until:Date.now()+30000,pending});
  return pending;
}

/** Device code alone is insufficient: Android and Windows can share POS001.
 * Only a Windows health snapshot for the exact authenticated session is evidence. */
export async function loadCoreWindowsPrintScope(session:PosSessionRow):Promise<CoreWindowsPrintScope|null>{
  if(!session.device_id||!session.device_code)return null;
  const db=getSupabaseServiceClient();
  const health=await db.from("pos_device_health_latest").select("runtime_version,peripheral_health,last_seen_at")
      .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id)
      .eq("pos_device_id",session.device_id).eq("pos_session_id",session.id)
      .eq("device_code",session.device_code).order("last_seen_at",{ascending:false}).limit(1).maybeSingle();
  if(health.error)throw new Error("windows_core_print_scope_unavailable");
  if(!String(health.data?.runtime_version??"").startsWith("cpipos-windows-native-bridge-"))return null;
  if(!await isActiveCorePackage(session.tenant_id))return null;
  const peripheral=health.data?.peripheral_health as Record<string,unknown>|null;
  const selectedPrinter=typeof peripheral?.selected_printer==="string"?peripheral.selected_printer.trim():"";
  // Do not use an unbound fallback if the authenticated Windows printer is unavailable.
  if(peripheral?.selected_printer_valid!==true||!selectedPrinter)throw new Error("windows_core_printer_not_ready");
  return {deviceCode:session.device_code,selectedPrinter,runtimeVersion:String(health.data?.runtime_version??"")};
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

/** A configured kitchen assignment may name the actual Windows printer while
 * the same physical printer is enrolled under the agent alias. Translate
 * only that exact local alias; never redirect another station to the cashier. */
export function isCoreWindowsLocalAlias(route:ResolvedPrinterRoute,scope:CoreWindowsPrintScope){
  const meta=route.printer.metadata as Record<string,unknown>|null;
  return route.source==="assignment"&&route.printer.connection_type==="LOCAL_BRIDGE"&&
    !meta?.target_runtime&&!meta?.windows_device_code&&
    (!route.runtimeDeviceCode||route.runtimeDeviceCode.toUpperCase()===scope.deviceCode.toUpperCase())&&
    route.printer.printer_name.trim().toLowerCase()===scope.selectedPrinter.trim().toLowerCase();
}
export function mapCoreWindowsKitchenRoutes(routes:ResolvedPrinterRoute[],scope:CoreWindowsPrintScope,receiptRoutes:ResolvedPrinterRoute[]){
  const result:ResolvedPrinterRoute[]=[];
  for(const route of routes){
    if(isCoreWindowsLocalAlias(route,scope)){
      const [target]=selectCoreWindowsReceiptRoute(receiptRoutes,scope);
      result.push({...route,printer:target.printer,printerDeviceId:target.printerDeviceId,runtimeDeviceCode:scope.deviceCode});
    }else if(route.printer.connection_type==="LOCAL_BRIDGE"){
      const meta=route.printer.metadata as Record<string,unknown>|null;
      if(meta?.target_runtime==="windows_native"&&String(meta.windows_device_code??"").toUpperCase()===scope.deviceCode.toUpperCase())result.push(route);
    }else result.push(route);
  }
  const unique=new Map<string,ResolvedPrinterRoute>();
  for(const route of result){
    const key=route.printer.id+":"+route.zoneKey;
    const existing=unique.get(key);
    if(existing&&existing.copies!==route.copies)throw new Error("windows_core_kitchen_copies_ambiguous");
    unique.set(key,route);
  }
  if(routes.length&&!unique.size)throw new Error("windows_core_kitchen_route_unassigned");
  return [...unique.values()];
}

/** A shift report may use an explicitly bound report printer, otherwise the
 * explicitly bound receipt printer. Never choose an unbound legacy row just
 * because it is first in the branch's printer list. */
export function selectCoreWindowsShiftRoute(routes:ResolvedPrinterRoute[],scope:CoreWindowsPrintScope):ResolvedPrinterRoute[]{
  const matches=routes.filter(route=>{
    const meta=route.printer.metadata as Record<string,unknown>|null;
    return route.printer.enabled&&["receipt","report"].includes(route.printer.printer_role)&&
      meta?.target_runtime==="windows_native"&&
      String(meta.windows_device_code??"").trim().toUpperCase()===scope.deviceCode.trim().toUpperCase();
  });
  // A deliberately configured network report station is not a stale local
  // bridge alias. Preserve it instead of moving its document to the till.
  const networkReports=routes.filter(route=>{
    const meta=route.printer.metadata as Record<string,unknown>|null;
    return route.printer.enabled&&route.printer.printer_role==="report"&&route.source==="assignment"&&
      ["NETWORK_ESC_POS","STAR_WEBPRNT"].includes(route.printer.connection_type)&&
      meta?.target_runtime!=="windows_native"&&(!route.runtimeDeviceCode||route.runtimeDeviceCode.toUpperCase()===scope.deviceCode.toUpperCase());
  });
  const reports=[...matches.filter(route=>route.printer.printer_role==="report"),...networkReports];
  const unique=[...new Map((reports.length?reports:matches).map(route=>[route.printer.id,route])).values()];
  if(unique.length>1)throw new Error("windows_core_shift_route_ambiguous");
  return unique;
}
