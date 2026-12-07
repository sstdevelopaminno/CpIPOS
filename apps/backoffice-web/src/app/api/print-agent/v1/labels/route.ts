import {requirePrintAgent,agentAuthFail} from "@/lib/printing/print-agent-service";
import {loadPosSubscriptionLifecycleGuard} from "@/lib/services/pos-subscription-lifecycle-guard-service";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {LABEL_PROTOCOL} from "@/lib/retail-wholesale/label-native-candidate";
import {labelRehearsalAllowed} from "@/lib/retail-wholesale/label-rehearsal-gate";
import {ok,fail} from "@/lib/http";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
export async function POST(req:Request){
 if(!labelRehearsalAllowed(process.env))return nc(fail("RW_LABEL_REHEARSAL_DISABLED","Label agent route disabled.",503));
 try{
  const agent=await requirePrintAgent(req),db=getPrimarySupabaseServiceClient();
  const raw=await req.text();if(raw.length>2048)return nc(fail("RW_LABEL_INVALID","Invalid request.",422));
  const body=JSON.parse(raw);
  if(!body||body.protocol!==LABEL_PROTOCOL||!["claim","finish","recover_ack"].includes(body.action))return nc(fail("RW_LABEL_PROTOCOL_REQUIRED","Dedicated label protocol required.",422));
  const current=await db.from("print_agents").select("id,status").eq("id",agent.id).eq("tenant_id",agent.tenant_id).eq("branch_id",agent.branch_id).eq("device_code",agent.device_code).eq("status","active").maybeSingle();
  if(current.error||!current.data)return nc(fail("RW_LABEL_AGENT_FORBIDDEN","Agent unavailable.",403));
  const scope={p_tenant:agent.tenant_id,p_branch:agent.branch_id,p_device:agent.device_code,p_agent:agent.id};
  if(body.action==="claim"){
   const life=await loadPosSubscriptionLifecycleGuard(agent.tenant_id,{forceFresh:true});
   if(!life||life.locked&&!life.exempt)return nc(fail("RW_LABEL_SUBSCRIPTION","Subscription unavailable.",423));
   const q=await db.rpc("rw_label_claim_rehearsal",{...scope,p_protocol:LABEL_PROTOCOL});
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
 }catch(e){return nc(agentAuthFail(e)??fail("RW_LABEL_AGENT_UNAVAILABLE","Label agent unavailable.",503));}
}
