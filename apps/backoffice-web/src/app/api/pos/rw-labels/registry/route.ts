import {requirePosSession,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {assertPosMenuPageAllowed} from "@/lib/server/pos-menu-policy-service";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {labelRehearsalAllowed} from "@/lib/retail-wholesale/label-rehearsal-gate";
import {validateLabelMedia} from "@/lib/retail-wholesale/label-native-candidate";
import {ok,fail} from "@/lib/http";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function POST(req:Request){
 if(!labelRehearsalAllowed(process.env))return nc(fail("RW_LABEL_REHEARSAL_DISABLED","Local rehearsal only.",503));
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_LABEL_ORIGIN","Same-origin JSON required.",403));
  const scope=await requirePosSession();requirePermission(scope,"settings:view");requirePermission(scope,"inventory:view");
  const s=scope.session;
  if(!s.device_code||!["owner","manager"].includes(s.role)||await getCustomPosStockUiMode(s.tenant_id)!=="retail_wholesale")return nc(fail("RW_LABEL_FORBIDDEN","Access denied.",403));
  await assertPosMenuPageAllowed(s.tenant_id,"/preview/pos/stock");
  await requirePosApiFeature({tenantId:s.tenant_id,branchId:s.branch_id},"stock_management");
  let v;try{
   const raw=await req.text();if(raw.length>4096)throw Error();v=JSON.parse(raw);
   if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).some(k=>!["printerId","agentId","runtime","paperWidth","paperHeight","dpi","mediaKind"].includes(k)))throw Error();
   if(typeof v.printerId!=="string"||!uuid.test(v.printerId)||typeof v.agentId!=="string"||!uuid.test(v.agentId)||!["windows_native","android_native"].includes(v.runtime))throw Error();
   validateLabelMedia({id:"draft",paperWidth:v.paperWidth,paperHeight:v.paperHeight,dpi:v.dpi,mediaKind:v.mediaKind});
  }catch{return nc(fail("RW_LABEL_INVALID","Invalid printer or media.",422));}
  const db=getPrimarySupabaseServiceClient();
  const [p,a]=await Promise.all([
   db.from("printer_profiles").select("id").eq("id",v.printerId).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("enabled",true).maybeSingle(),
   db.from("print_agents").select("id").eq("id",v.agentId).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("device_code",s.device_code).eq("status","active").maybeSingle()
  ]);
  if(p.error||a.error)return nc(fail("RW_LABEL_UNAVAILABLE","Registry unavailable.",503));
  if(!p.data||!a.data)return nc(fail("RW_LABEL_FORBIDDEN","Printer or agent outside authenticated scope.",403));
  const q=await db.rpc("rw_label_register_draft_rehearsal",{p_tenant:s.tenant_id,p_branch:s.branch_id,p_device:s.device_code,p_printer:p.data.id,p_agent:a.data.id,p_runtime:v.runtime,p_transport:v.runtime==="windows_native"?"windows_spool_custom_v1":"android_label_raster_v1",p_width:v.paperWidth,p_height:v.paperHeight,p_dpi:v.dpi,p_kind:v.mediaKind});
  if(q.error||typeof q.data!=="string")return nc(fail("RW_LABEL_UNAVAILABLE","Draft registration unconfirmed.",503));
  return nc(ok({binding_id:q.data,enabled:false,capability_verified:false},201));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_LABEL_UNAVAILABLE","Registry unavailable.",503));}
}
