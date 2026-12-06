import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
import {parseLiveTransferDraft} from "@/lib/retail-wholesale/live-transfer-draft";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
function nc(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
class Gate extends Error{constructor(public code:string,public status:number){super(code);}}
async function scope(){
 const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
 if(!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED})||process.env.RW_LIVE_TRANSFER_DRAFT_ENABLED!=="true")throw new Gate("RW_TRANSFER_DRAFT_DISABLED",503);
 if(!a.tenantId||!a.branchId||!a.userId||(a.branchRole!=="owner"&&a.branchRole!=="manager"))throw new Gate("RW_FORBIDDEN",403);
 await requirePosApiFeature(a,"stock_management");
 const db=getPrimarySupabaseServiceClient(),common={p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId};
 const access=await db.rpc("rw_require_live_actor_v1",{...common,p_owner:false});
 if(access.error)throw new Gate("RW_FORBIDDEN",403);
 const gate=await db.from("rw_live_branch_release").select("stage,transfer_draft_enabled").eq("tenant_id",a.tenantId).eq("branch_id",a.branchId).maybeSingle();
 if(gate.error)throw new Gate("RW_TRANSFER_UNAVAILABLE",503);
 if(gate.data?.stage!=="readiness"||gate.data.transfer_draft_enabled!==true)throw new Gate("RW_TRANSFER_DRAFT_DISABLED",403);
 let executionEnabled=false;
 if(process.env.RW_LIVE_TRANSFER_EXECUTION_ENABLED==="true"){
  const execution=await db.from("rw_live_branch_release").select("transfer_execution_enabled").eq("tenant_id",a.tenantId).eq("branch_id",a.branchId).maybeSingle();
  executionEnabled=!execution.error&&execution.data?.transfer_execution_enabled===true;
 }
 return {db,common,owner:a.branchRole==="owner",executionEnabled};
}
function error(e:unknown){if(e instanceof Gate)return nc(fail(e.code,"Transfer unavailable.",e.status));if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_TRANSFER_UNAVAILABLE","Transfer unavailable.",503));}
export async function GET(req:Request){
 try{
 const {db,common,owner,executionEnabled}=await scope();
 if(new URL(req.url).search)return nc(fail("RW_INVALID_SCOPE","Use current session.",422));
 const [warehouses,transfers]=await Promise.all([
 db.from("rw_warehouses").select("id,code,name",{count:"exact"}).eq("tenant_id",common.p_tenant).eq("active",true).order("code").limit(100),
 db.from("rw_warehouse_transfers").select("id,warehouse_id,status,created_at,created_by,rw_warehouse_transfer_lines(sku,quantity,received)",{count:"exact"}).eq("tenant_id",common.p_tenant).eq("destination_branch_id",common.p_branch).order("created_at",{ascending:false}).order("id").limit(100)]);
 if(warehouses.error||transfers.error)return nc(fail("RW_TRANSFER_UNAVAILABLE","Transfer unavailable.",503));
 return nc(ok({branchId:common.p_branch,warehouses:warehouses.data??[],transfers:(transfers.data??[]).map(({created_by,...row})=>({...row,canApprove:executionEnabled&&owner&&row.status==="draft"&&created_by!==common.p_actor,canDispatch:executionEnabled&&owner&&row.status==="approved"})),limited:(warehouses.count??0)>100||(transfers.count??0)>100,executionEnabled}));
 }catch(e){return error(e);}
}
export async function POST(req:Request){
 try{
 if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
 const {db,common}=await scope();
 let c;try{const raw=await req.text();if(raw.length>65536)throw new Error();c=parseLiveTransferDraft(JSON.parse(raw));}catch{return nc(fail("INVALID_TRANSFER","Invalid transfer draft.",422));}
 const r=await db.rpc("rw_live_create_transfer_v1",{...common,p_warehouse:c.warehouseId,p_request:c.requestId,p_lines:c.lines});
 if(r.error){const code=r.error.message?.split("\n")[0]??"";if(["REQUEST_CONFLICT","INVALID_LOCATION","SKU_NOT_REGISTERED","AMBIGUOUS_DESTINATION_SKU","INVALID_DESTINATION_MAPPING","DUPLICATE_SKU","RW_TRANSFER_DRAFT_DISABLED"].includes(code))return nc(fail(code,"Draft rejected.",409));return nc(fail("RW_TRANSFER_UNAVAILABLE","Transfer unavailable.",503));}
 return nc(ok(r.data));
 }catch(e){return error(e);}
}
