import "server-only";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import type {PosSessionRow} from "@/lib/pos-session-guard";
import {loadCoreWindowsPrintScope,supportsCoreWindowsWarmRenderer} from "./windows-core-print-scope";
import {coreWindowsThermalLayout,profileLayout,type WindowsThermalProfile} from "./windows-thermal-profile";

/** Only an enabled profile explicitly bound to the authenticated POS device.
 * No secrets, printer connection credentials, or other tenant profiles leave the server. */
export async function loadWindowsThermalProfile(session:PosSessionRow,purpose:"receipt"|"report"):Promise<WindowsThermalProfile|null>{
  if(!session.device_code||!session.branch_id)return null;
  const [core,{data,error}]=await Promise.all([loadCoreWindowsPrintScope(session).catch(()=>null),getSupabaseServiceClient().from("printer_profiles")
    .select("printer_name,printer_role,paper_width_mm,metadata")
    .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id)
    .eq("enabled",true).in("printer_role",["receipt","report"])
    .eq("metadata->>target_runtime","windows_native")
    .eq("metadata->>windows_device_code",session.device_code)]);
  if(error||!data)return null;
  const primary=data.filter(p=>p.printer_role===purpose);
  const candidates=primary.length?primary:data.filter(p=>p.printer_role==="receipt");
  if(candidates.length!==1)return null;
  const p=candidates[0];
  if(!p.printer_name||(p.paper_width_mm!==58&&p.paper_width_mm!==80))return null;
  const meta=(p.metadata??{}) as Record<string,unknown>;
  // The authorized queue profile may be named "Windows Print Agent", not the
  // installed driver. Resolve its physical name from this exact POS session;
  // never use the name of another user's Windows station.
  return {printerName:core?.selectedPrinter??p.printer_name,paper:p.paper_width_mm,...(core?coreWindowsThermalLayout(p.paper_width_mm,meta.windows_receipt_printable_mm,meta.windows_receipt_offset_mm):profileLayout(p.paper_width_mm,meta.windows_receipt_printable_mm,meta.windows_receipt_offset_mm)),coreWindows:Boolean(core),coreWarm:meta.windows_html_fast_renderer!==false&&supportsCoreWindowsWarmRenderer(core?.runtimeVersion),prewarm:meta.windows_html_fast_renderer===true||(meta.windows_html_fast_renderer!==false&&supportsCoreWindowsWarmRenderer(core?.runtimeVersion))};
}
