import {requirePrintAgent,agentAuthFail} from "@/lib/printing/print-agent-service";
import {loadPosSubscriptionLifecycleGuard} from "@/lib/services/pos-subscription-lifecycle-guard-service";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {LABEL_PROTOCOL} from "@/lib/retail-wholesale/label-native-candidate";
import {labelRehearsalAllowed,labelAndroidUsbQaAllowed} from "@/lib/retail-wholesale/label-rehearsal-gate";
import {ok,fail} from "@/lib/http";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
export async function POST(req:Request){
 if(!labelRehearsalAllowed(process.env))return nc(fail("RW_LABEL_REHEARSAL_DISABLED","Label agent route disabled.",503));
 try{
  const agent=await requirePrintAgent(req),db=getPrimarySupabaseServiceClient();
  const raw=await req.text();if(raw.length>2048)return nc(fail("RW_LABEL_INVALID","Invalid request.",422));
  const body=JSON.parse(raw);
  if(!body||body.protocol!==LABEL_PROTOCOL||!["claim","heartbeat","finish","recover_ack"].includes(body.action))return nc(fail("RW_LABEL_PROTOCOL_REQUIRED","Dedicated label protocol required.",422));
  const current=await db.from("print_agents").select("id,status").eq("id",agent.id).eq("api_key_hash",agent.api_key_hash).eq("tenant_id",agent.tenant_id).eq("branch_id",agent.branch_id).eq("device_code",agent.device_code).eq("status","active").maybeSingle();
  if(current.error||!current.data)return nc(fail("RW_LABEL_AGENT_FORBIDDEN","Agent unavailable.",403));
  const scope={p_tenant:agent.tenant_id,p_branch:agent.branch_id,p_device:agent.device_code,p_agent:agent.id};
  if(body.action==="claim"||body.action==="heartbeat"){
   if(typeof body.printerId!=="string"||!uuid.test(body.printerId)||typeof body.mediaId!=="string"||!uuid.test(body.mediaId))return nc(fail("RW_LABEL_BINDING_REQUIRED","Exact enrolled printer and media required.",422));
   const binding={p_printer:body.printerId,p_media:body.mediaId};
   const usbRequested=body.usb!==undefined;
   let usb:{p_usb:string;p_firmware:string;p_gap:number}|null=null;
   if(usbRequested){
    if(!labelAndroidUsbQaAllowed(process.env))return nc(fail("RW_LABEL_ANDROID_QA_DISABLED","Android USB QA disabled.",503));
    const u=body.usb;
    if(!u||typeof u!=="object"||Array.isArray(u)||Object.keys(u).sort().join(",")!=="fingerprint,firmware,gapMm"||
       typeof u.fingerprint!=="string"||!/^usb-sha256:[0-9a-f]{64}$/.test(u.fingerprint)||
       typeof u.firmware!=="string"||u.firmware.length<1||u.firmware.length>160||u.firmware!==u.firmware.trim()||
       typeof u.gapMm!=="number"||!Number.isFinite(u.gapMm)||u.gapMm<0.1||u.gapMm>20||Math.abs(u.gapMm*10-Math.round(u.gapMm*10))>1e-7)
      return nc(fail("RW_LABEL_USB_INVALID","Exact approved USB identity and gap required.",422));
    usb={p_usb:u.fingerprint,p_firmware:u.firmware,p_gap:u.gapMm};
   }
   if(await getCustomPosStockUiMode(agent.tenant_id)!=="retail_wholesale")return nc(fail("RW_LABEL_MODE","RW label entitlement required.",403));
   await requirePosApiFeature({tenantId:agent.tenant_id,branchId:agent.branch_id},"stock_management");
   const life=await loadPosSubscriptionLifecycleGuard(agent.tenant_id,{forceFresh:true});
   if(!life||life.locked&&!life.exempt)return nc(fail("RW_LABEL_SUBSCRIPTION","Subscription unavailable.",423));
   if(body.action==="heartbeat"){
    const q=usb?await db.rpc("rw_label_android_usb_heartbeat_rehearsal",{...scope,...binding,...usb}):
      await db.rpc("rw_label_heartbeat_rehearsal",{...scope,...binding});
    if(q.error||q.data!==true)return nc(fail("RW_LABEL_HEARTBEAT_DENIED","Enrolled label capability unavailable.",409));
    return nc(ok({ready:true,agentId:agent.id,printerId:body.printerId,mediaId:body.mediaId}));
   }
   const q=usb?await db.rpc("rw_label_android_usb_claim_rehearsal",{...scope,...binding,...usb}):
     await db.rpc("rw_label_claim_rehearsal",{...scope,...binding,p_protocol:LABEL_PROTOCOL});
   if(q.error)return nc(fail("RW_LABEL_CLAIM_UNAVAILABLE","Claim unavailable.",503));
   return nc(ok({jobs:q.data??[]}));
  }
  if(body.action==="recover_ack"){
   if(typeof body.jobId!=="string"||!uuid.test(body.jobId))return nc(fail("RW_LABEL_INVALID_JOB","Invalid job.",422));
   const q=await db.rpc("rw_label_recover_ack_rehearsal",{...scope,p_id:body.jobId});
   if(q.error||q.data!==true)return nc(fail("RW_LABEL_RECOVERY_DENIED","No confirmed positive ACK or station quarantined. Do not reprint.",409));
   return nc(ok({recoverable:true,physical_print_confirmed:false}));
  }
  // ACK of an already-spooled sheet remains allowed even after subscription lock.
  if(typeof body.jobId!=="string"||!uuid.test(body.jobId)||typeof body.claimToken!=="string"||!uuid.test(body.claimToken)||typeof body.ack!=="boolean")return nc(fail("RW_LABEL_INVALID_ACK","Invalid acknowledgement.",422));
  const q=await db.rpc("rw_label_finish_rehearsal",{...scope,p_id:body.jobId,p_token:body.claimToken,p_ack:body.ack});
  if(q.error||q.data!==true)return nc(fail("RW_LABEL_ACK_UNCONFIRMED","Check job; do not print again.",409));
  return nc(ok({acknowledged:true,physical_print_confirmed:false}));
 }catch(e){return nc(featureGateFail(e)??agentAuthFail(e)??fail("RW_LABEL_AGENT_UNAVAILABLE","Label agent unavailable.",503));}
}
