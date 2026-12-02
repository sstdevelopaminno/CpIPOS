import "server-only";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import type {PosSessionRow} from "@/lib/pos-session-guard";
import {loadCoreWindowsPrintScope,supportsCoreWindowsWarmRenderer} from "./windows-core-print-scope";
import {coreWindowsThermalLayout,profileLayout,type WindowsThermalProfile} from "./windows-thermal-profile";

/** Only an enabled profile explicitly bound to the authenticated POS device.
 * No secrets, printer connection credentials, or other tenant profiles leave the server. */
export async function loadWindowsThermalProfile(session:PosSessionRow,purpose:"receipt"|"report"):Promise<WindowsThermalProfile|null>{
  if(!session.device_code||!session.branch_id||!session.device_id)return null;
  const db=getPrimarySupabaseServiceClient();
  const [core,{data,error},health]=await Promise.all([loadCoreWindowsPrintScope(session).catch(()=>null),db.from("printer_profiles")
    .select("printer_name,printer_role,paper_width_mm,metadata")
    .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id)
    .eq("enabled",true).in("printer_role",["receipt","report"])
    .eq("metadata->>target_runtime","windows_native")
    .eq("metadata->>windows_device_code",session.device_code),db.from("pos_device_health_latest").select("runtime_version,peripheral_health,last_seen_at").eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("pos_device_id",session.device_id).eq("pos_session_id",session.id).eq("device_code",session.device_code).like("runtime_version","cpipos-windows%").order("last_seen_at",{ascending:false}).limit(1).maybeSingle()]);
  if(error||!data||health.error)return null;
  const peripheral=(health.data?.peripheral_health??{}) as Record<string,unknown>;
  const physical=typeof peripheral.selected_printer==="string"?peripheral.selected_printer.trim():"";
  if(peripheral.selected_printer_valid!==true||!physical||!health.data?.last_seen_at||Date.now()-Date.parse(health.data.last_seen_at)>180_000)return null;
  const primary=data.filter(p=>p.printer_role===purpose);
  const candidates=primary.length?primary:data.filter(p=>p.printer_role==="receipt");
  if(candidates.length!==1)return null;
  const p=candidates[0];
  if(!p.printer_name||(p.paper_width_mm!==58&&p.paper_width_mm!==80))return null;
  const meta=(p.metadata??{}) as Record<string,unknown>;
  // The authorized queue profile may be named "Windows Print Agent", not the
  // installed driver. Resolve its physical name from this exact POS session;
  // never use the name of another user's Windows station.
  return {printerName:physical,paper:p.paper_width_mm,...(core?coreWindowsThermalLayout(p.paper_width_mm,meta.windows_receipt_printable_mm,meta.windows_receipt_offset_mm):profileLayout(p.paper_width_mm,meta.windows_receipt_printable_mm,meta.windows_receipt_offset_mm)),coreWindows:Boolean(core),coreWarm:meta.windows_html_fast_renderer!==false&&supportsCoreWindowsWarmRenderer(core?.runtimeVersion),prewarm:meta.windows_html_fast_renderer===true||(meta.windows_html_fast_renderer!==false&&supportsCoreWindowsWarmRenderer(core?.runtimeVersion))};
}
