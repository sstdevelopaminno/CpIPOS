import "server-only";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {profileLayout,type WindowsThermalProfile} from "./windows-thermal-profile";

/** Only an enabled profile explicitly bound to the authenticated POS device.
 * No secrets, printer connection credentials, or other tenant profiles leave the server. */
export async function loadWindowsThermalProfile(session:{tenant_id:string;branch_id:string|null;device_code?:string|null},purpose:"receipt"|"report"):Promise<WindowsThermalProfile|null>{
  if(!session.device_code||!session.branch_id)return null;
  const {data,error}=await getSupabaseServiceClient().from("printer_profiles")
    .select("printer_name,printer_role,paper_width_mm,metadata")
    .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id)
    .eq("enabled",true).in("printer_role",["receipt","report"])
    .eq("metadata->>target_runtime","windows_native")
    .eq("metadata->>windows_device_code",session.device_code);
  if(error||!data)return null;
  const primary=data.filter(p=>p.printer_role===purpose);
  const candidates=primary.length?primary:data.filter(p=>p.printer_role==="receipt");
  if(candidates.length!==1)return null;
  const p=candidates[0];
  if(!p.printer_name||(p.paper_width_mm!==58&&p.paper_width_mm!==80))return null;
  const meta=(p.metadata??{}) as Record<string,unknown>;
  return {printerName:p.printer_name,paper:p.paper_width_mm,...profileLayout(p.paper_width_mm,meta.windows_receipt_printable_mm,meta.windows_receipt_offset_mm),prewarm:meta.windows_html_fast_renderer===true};
}
