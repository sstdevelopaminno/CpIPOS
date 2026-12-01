import { fail, ok } from "@/lib/http";
import { ItAdminGuardError, requireItSupport, requireItAdmin } from "@/lib/it-admin-guard";
import { getPrimarySupabaseServiceClient } from "@/lib/supabase-admin";
import { isRetailWholesaleProfile } from "@/lib/retail-wholesale/profile";
export const dynamic="force-dynamic";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const enabled=()=>process.env.VERCEL_ENV==="production"&&/^https:\/\/deejlitaivfnsbwqdugy\.supabase\.co\/?$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL??"")&&process.env.RW_IT_CATALOG_PROVISIONING_ENABLED==="true"&&process.env.RW_CATALOG_ENABLED==="true";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private,no-store,max-age=0");return r;};
const denied=(e:unknown)=>nc(e instanceof ItAdminGuardError?fail(e.code,"IT authentication required.",e.status):fail("RW_IT_UNAVAILABLE","Unable to verify RW provisioning.",503));
type Context={params:Promise<{tenantId:string}>};
export async function GET(_req:Request,context:Context){
 try{
  const {auth}=await requireItSupport();const {tenantId}=await context.params;
  if(!uuid.test(tenantId))return nc(fail("RW_INVALID_SCOPE","Invalid tenant.",422));
  const db=getPrimarySupabaseServiceClient();
  const [t,b,c,l,r]=await Promise.all([
   db.from("tenants").select("id,is_active").eq("id",tenantId).maybeSingle(),
   db.from("branches").select("id,name,is_active").eq("tenant_id",tenantId).order("name"),
   db.from("tenant_subscription_contracts").select("package_id,status,currency,ended_at,metadata").eq("tenant_id",tenantId).in("status",["trial","active"]),
   db.from("tenant_subscription_runtime").select("lifecycle_status,access_locked,expires_at,lock_reason").eq("tenant_id",tenantId).maybeSingle(),
   db.from("rw_live_branch_release").select("branch_id,stage,catalog_enabled,approval_ref,created_at").eq("tenant_id",tenantId)
  ]);
  if([t,b,c,l,r].some(x=>x.error))return nc(fail("RW_IT_UNAVAILABLE","Unable to verify RW provisioning.",503));
  if(!t.data)return nc(fail("RW_INVALID_SCOPE","Tenant not found.",404));
  const effective=(c.data??[]).filter(x=>!x.ended_at||Date.parse(x.ended_at)>Date.now());
  const contract=effective.length===1?effective[0]:null;
  let eligible=false;
  if(contract){const p=await db.from("subscription_packages").select("code").eq("id",contract.package_id).maybeSingle();if(p.error)return nc(fail("RW_IT_UNAVAILABLE","Unable to verify package.",503));eligible=contract.currency==="THB"&&isRetailWholesaleProfile(p.data?.code,contract.metadata?.sales_modes);}
  const life=l.data;
  const accessEligible=!!life&&!life.access_locked&&["active","trial"].includes(life.lifecycle_status)&&(!life.expires_at||Date.parse(life.expires_at)>Date.now())&&life.lock_reason!=="subscription_payment_provisional_review";
  return nc(ok({eligible,accessEligible,tenantActive:t.data.is_active,provisioningEnabled:enabled(),canApprove:auth.platformRole==='it_admin',lifecycle:life?.lifecycle_status??null,branches:(b.data??[]).map(x=>({...x,release:(r.data??[]).find(y=>y.branch_id===x.id)??null}))}));
 }catch(e){return denied(e);}
}
export async function POST(req:Request,context:Context){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  const {auth}=await requireItAdmin(),{tenantId}=await context.params;
  if(!enabled())return nc(fail("RW_IT_NOT_ENABLED","Provisioning is disabled pending release approval.",503));
  const raw=await req.text();if(raw.length>2048)return nc(fail("RW_INVALID_APPROVAL","Invalid approval.",422));
  let body:Record<string,unknown>;try{const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw Error();body=parsed;}catch{return nc(fail("RW_INVALID_APPROVAL","Invalid approval.",422));}
  if(Object.keys(body).length!==3||Object.keys(body).some(k=>!["branchId","approvalRef","confirmed"].includes(k))||!uuid.test(tenantId)||typeof body.branchId!=="string"||!uuid.test(body.branchId)||typeof body.approvalRef!=="string"||body.approvalRef.trim().length<12||body.approvalRef.trim().length>120||body.confirmed!==true)return nc(fail("RW_INVALID_APPROVAL","Branch, approval reference and confirmation required.",422));
  // Actor always comes from authenticated IT Control Plane; never caller body.
  const r=await getPrimarySupabaseServiceClient().rpc("rw_it_approve_catalog_v1",{p_tenant:tenantId,p_branch:body.branchId,p_actor:auth.userId,p_approval_ref:body.approvalRef.trim()});
  if(r.error){const code=r.error.message?.split("\n")[0]??"";
   if(["RW_IT_APPROVER_REQUIRED","RW_THB_REQUIRED","FORBIDDEN_PROCUREMENT","RW_OWNER_REQUIRED","RW_LIFECYCLE_NOT_ELIGIBLE"].includes(code))return nc(fail(code,"Tenant or operator is not eligible.",403));
   if(["RW_EXISTING_RELEASE_REVIEW_REQUIRED","RW_EXISTING_DATA_REVIEW_REQUIRED"].includes(code))return nc(fail(code,"Existing data or approval requires review.",409));
   return nc(fail("RW_IT_UNAVAILABLE","Approval could not be recorded.",503));
  }
  return nc(ok(r.data,201));
 }catch(e){return denied(e);}
}
