import {requirePosSession,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {assertPosMenuPageAllowed} from "@/lib/server/pos-menu-policy-service";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {parseLabelPreflight} from "@/lib/retail-wholesale/label-preflight";
import {labelRehearsalAllowed,labelAndroidUsbQaAllowed} from "@/lib/retail-wholesale/label-rehearsal-gate";
import {LABEL_PROTOCOL,planDedicatedLabelSheets,type LabelPrinterBinding,type LabelAgentCapability} from "@/lib/retail-wholesale/label-native-candidate";
import type {LabelLine} from "@/lib/retail-wholesale/label-print";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const denied=()=>nc(fail("RW_LABEL_REHEARSAL_DISABLED","Dedicated label printing is not enabled in this environment.",503));
async function context(){
 const s=await requirePosSession();requirePermission(s,"inventory:view");
 const {tenant_id:tenantId,branch_id:branchId,device_code:deviceCode,user_id:actorId,role}=s.session;
 if(!deviceCode||!["owner","manager"].includes(role)||await getCustomPosStockUiMode(tenantId)!=="retail_wholesale")throw new PosGuardError("RW_LABEL_FORBIDDEN","Access denied.",403);
 await assertPosMenuPageAllowed(tenantId,"/preview/pos/stock");
 await requirePosApiFeature({tenantId,branchId},"stock_management");
 return {tenantId,branchId,deviceCode,actorId};
}
async function registry(scope:Awaited<ReturnType<typeof context>>){
 const db=getPrimarySupabaseServiceClient();
 const q=await db.rpc("rw_label_registry_rehearsal",{p_tenant:scope.tenantId,p_branch:scope.branchId,p_device:scope.deviceCode});
 if(q.error||!Array.isArray(q.data))throw Error("RW_LABEL_REGISTRY_UNAVAILABLE");
 const entries=[] as Array<{bindingId:string;name:string;binding:LabelPrinterBinding;agent:LabelAgentCapability;ready:boolean}>;
 for(const row of q.data){
  const [p,a]=await Promise.all([
   db.from("printer_profiles").select("id,printer_name,enabled").eq("tenant_id",scope.tenantId).eq("branch_id",scope.branchId).eq("id",row.printer_id).eq("enabled",true).maybeSingle(),
   db.from("print_agents").select("id,status,device_code").eq("tenant_id",scope.tenantId).eq("branch_id",scope.branchId).eq("id",row.agent_id).eq("device_code",scope.deviceCode).eq("status","active").maybeSingle()
  ]);
  if(p.error||a.error)throw Error("RW_LABEL_REGISTRY_UNAVAILABLE");
  if(!p.data||!a.data)continue;
  // Android USB is eligible only for the independently approved disposable QA
  // registry and separate flag. Normal Windows and receipt paths are unchanged.
  if(!((row.runtime==="windows_native"&&row.transport==="windows_spool_custom_v1")||
      (labelAndroidUsbQaAllowed(process.env)&&row.runtime==="android_native"&&row.transport==="android_label_raster_v1")))continue;
  const b:LabelPrinterBinding={tenantId:scope.tenantId,branchId:scope.branchId,deviceCode:scope.deviceCode,printerId:row.printer_id,agentId:row.agent_id,enabled:true,purpose:"barcode_label",runtime:row.runtime,transport:row.transport,media:{id:row.media_id,paperWidth:Number(row.paper_width),paperHeight:Number(row.paper_height),dpi:row.dpi,mediaKind:row.media_kind}};
  const agent:LabelAgentCapability={tenantId:scope.tenantId,branchId:scope.branchId,deviceCode:scope.deviceCode,agentId:row.agent_id,printerIds:[row.printer_id],active:row.ready===true,lastSeenMs:Date.parse(row.last_seen_at??""),protocol:LABEL_PROTOCOL,runtime:b.runtime,transport:b.transport};
  entries.push({bindingId:row.binding_id,name:p.data.printer_name,binding:b,agent,ready:row.ready===true});
 }
 return entries;
}
function error(e:unknown){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_LABEL_UNAVAILABLE","Label queue unavailable; do not retry an unknown print.",503));}
export async function GET(req:Request){
 if(!labelRehearsalAllowed(process.env))return denied();
 try{const s=await context();const requestId=new URL(req.url).searchParams.get("requestId");
 if(requestId!==null){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId))return nc(fail("RW_LABEL_INVALID","Invalid request ID.",422));
  const q=await getPrimarySupabaseServiceClient().rpc("rw_label_status_rehearsal",{p_tenant:s.tenantId,p_branch:s.branchId,p_device:s.deviceCode,p_actor:s.actorId,p_request:requestId});
  if(q.error)return nc(fail("RW_LABEL_STATUS_UNAVAILABLE","Status unavailable; do not print again.",503));
  if(!q.data)return nc(fail("RW_LABEL_REQUEST_NOT_FOUND","Request not found in this session scope; do not automatically retry.",404));
  const attested=await getPrimarySupabaseServiceClient().rpc("rw_label_attestation_status_rehearsal",{p_tenant:s.tenantId,p_branch:s.branchId,p_device:s.deviceCode,p_actor:s.actorId,p_request:requestId});
  if(attested.error||typeof attested.data!=="boolean")return nc(fail("RW_LABEL_STATUS_UNAVAILABLE","Attestation status unavailable.",503));
  return nc(ok({...q.data,operator_attested:attested.data}));
 }
 const entries=await registry(s);
 return nc(ok({branchId:s.branchId,printers:entries.map(x=>({bindingId:x.bindingId,name:x.name,media:x.binding.media,runtime:x.binding.runtime,ready:x.ready}))}));
 }catch(e){return error(e);}
}
export async function POST(req:Request){
 if(!labelRehearsalAllowed(process.env))return denied();
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_LABEL_ORIGIN","Same-origin JSON required.",403));
  const s=await context();let c;
  try{const raw=await req.text();if(raw.length>65536)throw Error();c=parseLabelPreflight(JSON.parse(raw));}catch{return nc(fail("RW_LABEL_INVALID","Invalid request.",422));}
  if(c.branchId!==s.branchId)return nc(fail("RW_LABEL_BRANCH_REQUIRED","Switch to the target branch session first.",403));
  // printerId in the preflight wire format is the explicitly selected binding ID here.
  const entry=(await registry(s)).find(x=>x.bindingId===c.printerId);
  if(!entry||!entry.ready)return nc(fail("RW_LABEL_ROUTE_UNAVAILABLE","Selected printer/media is unavailable.",409));
  const db=getPrimarySupabaseServiceClient(),byId=new Map<string,LabelLine["product"]>();
  for(let i=0;i<c.items.length;i+=100){
   const q=await db.from("products").select("id,sku,name,price").eq("tenant_id",s.tenantId).eq("branch_id",s.branchId).eq("is_active",true).is("deleted_at",null).in("id",c.items.slice(i,i+100).map(x=>x.productId));
   if(q.error)throw Error("RW_LABEL_PRODUCT_LOOKUP");
   for(const p of q.data??[]){const price=Number(p.price);if(typeof p.name!=="string"||!Number.isFinite(price)||price<0)return nc(fail("RW_LABEL_INVALID_PRODUCT","Product requires review.",409));byId.set(p.id,{id:p.id,sku:p.sku,name:p.name,price});}
  }
  const lines:LabelLine[]=[];
  for(const item of c.items){const product=byId.get(item.productId);if(!product)return nc(fail("RW_LABEL_PRODUCT_UNAVAILABLE","Product not available in this branch.",404));lines.push({product,copies:item.copies});}
  let plan;try{plan=planDedicatedLabelSheets({scope:s,printerId:entry.binding.printerId,bindings:[entry.binding],agents:[entry.agent],nowMs:Date.now(),requestId:c.requestId,lines,settings:c.settings});}catch{return nc(fail("RW_LABEL_LAYOUT_OR_ROUTE","Check media and printer readiness.",422));}
  const q=await db.rpc("rw_label_enqueue_rehearsal",{p_tenant:s.tenantId,p_branch:s.branchId,p_device:s.deviceCode,p_actor:s.actorId,p_request:c.requestId,p_binding:entry.bindingId,p_sheets:plan.sheets.map(x=>x.payload)});
  if(q.error||typeof q.data!=="string")return nc(fail("RW_LABEL_ENQUEUE_UNCONFIRMED","Check existing request before retrying.",409));
  return nc(ok({mode:"local_rehearsal",queued:true,batch_id:q.data,total_labels:plan.totalLabels,total_sheets:plan.totalSheets,physical_print_confirmed:false}));
 }catch(e){return error(e);}
}

export async function PATCH(req:Request){
 if(!labelRehearsalAllowed(process.env))return denied();
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_LABEL_ORIGIN","Same-origin JSON required.",403));
  const s=await context();
  let v;try{const raw=await req.text();if(raw.length>4096)throw Error();v=JSON.parse(raw);
   if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).some(k=>!["requestId","count","evidence","scanChecked"].includes(k))||typeof v.requestId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.requestId)||!Number.isSafeInteger(v.count)||v.count<1||v.count>500||typeof v.evidence!=="string"||v.evidence.trim().length<10||v.evidence.trim().length>500||v.scanChecked!==true)throw Error();
  }catch{return nc(fail("RW_LABEL_ATTEST_INVALID","Count and physical scan evidence required.",422));}
  const q=await getPrimarySupabaseServiceClient().rpc("rw_label_attest_rehearsal",{p_tenant:s.tenantId,p_branch:s.branchId,p_device:s.deviceCode,p_actor:s.actorId,p_request:v.requestId,p_count:v.count,p_evidence:v.evidence.trim()});
  if(q.error||q.data?.operator_attested!==true)return nc(fail("RW_LABEL_ATTEST_UNCONFIRMED","Check existing request; do not print again.",409));
  return nc(ok(q.data));
 }catch(e){return error(e);}
}
