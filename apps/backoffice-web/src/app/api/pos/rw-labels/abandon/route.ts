import {requirePosSession,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {assertPosMenuPageAllowed} from "@/lib/server/pos-menu-policy-service";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {labelRehearsalAllowed} from "@/lib/retail-wholesale/label-rehearsal-gate";
import {ok,fail} from "@/lib/http";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
export async function POST(req:Request){
 if(!labelRehearsalAllowed(process.env))return nc(fail("RW_LABEL_REHEARSAL_DISABLED","Local rehearsal only.",503));
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_LABEL_ORIGIN","Same-origin JSON required.",403));
  const scope=await requirePosSession();requirePermission(scope,"inventory:view");requirePermission(scope,"settings:view");
  const s=scope.session;
  if(!s.device_code||!["owner","manager"].includes(s.role)||await getCustomPosStockUiMode(s.tenant_id)!=="retail_wholesale")return nc(fail("RW_LABEL_FORBIDDEN","Access denied.",403));
  await assertPosMenuPageAllowed(s.tenant_id,"/preview/pos/stock");
  await requirePosApiFeature({tenantId:s.tenant_id,branchId:s.branch_id},"stock_management");
  let v;try{const raw=await req.text();if(raw.length>4096)throw Error();v=JSON.parse(raw);
   if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).some(k=>!["requestId","evidence","stationStopped"].includes(k))||typeof v.requestId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.requestId)||typeof v.evidence!=="string"||v.evidence.trim().length<20||v.evidence.trim().length>500||v.stationStopped!==true)throw Error();
  }catch{return nc(fail("RW_LABEL_ABANDON_INVALID","Station inspection and evidence required.",422));}
  const q=await getPrimarySupabaseServiceClient().rpc("rw_label_abandon_rehearsal",{p_tenant:s.tenant_id,p_branch:s.branch_id,p_device:s.device_code,p_actor:s.user_id,p_request:v.requestId,p_evidence:v.evidence.trim()});
  if(q.error||q.data?.abandoned!==true)return nc(fail("RW_LABEL_ABANDON_UNCONFIRMED","Cannot confirm cancellation. Keep station halted.",409));
  return nc(ok(q.data));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_LABEL_UNAVAILABLE","Keep station halted.",503));}
}
