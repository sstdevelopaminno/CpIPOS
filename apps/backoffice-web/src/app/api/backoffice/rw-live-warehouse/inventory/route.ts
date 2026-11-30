import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
import {parseWarehouseInventory} from "@/lib/retail-wholesale/live-warehouse-inventory";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
export async function GET(req:Request){
 try{
 const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
 if(!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED}))return nc(fail("RW_LIVE_DISABLED","Disabled.",503));
 if(!a.tenantId||!a.branchId||!a.userId||a.branchRole!=="owner")return nc(fail("RW_FORBIDDEN","Owner required.",403));
 await requirePosApiFeature(a,"stock_management");
 const q=new URL(req.url).searchParams,page=q.get("page")??"0",query=(q.get("q")??"").trim();
 if([...q.keys()].some(k=>k!=="page"&&k!=="q")||q.getAll("page").length>1||q.getAll("q").length>1||!/^\d{1,4}$/.test(page)||query.length>120)return nc(fail("RW_INVALID_SCOPE","Invalid filter.",422));
 const r=await getPrimarySupabaseServiceClient().rpc("rw_live_warehouse_inventory_v1",{p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId,p_page:Number(page),p_query:query});
 if(r.error){const denied=["RW_NOT_ENROLLED","RW_THB_REQUIRED","FORBIDDEN_PROCUREMENT"].includes(r.error.message);return nc(fail(denied?"RW_FORBIDDEN":"RW_WAREHOUSE_UNAVAILABLE","Inventory unavailable.",denied?403:503));}
 const parsed=parseWarehouseInventory(r.data);
 return nc(parsed?ok(parsed):fail("RW_WAREHOUSE_UNAVAILABLE","Inventory unavailable.",503));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_WAREHOUSE_UNAVAILABLE","Inventory unavailable.",503));}
}
