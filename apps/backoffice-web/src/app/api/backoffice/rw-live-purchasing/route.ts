import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {PosGuardError} from "@/lib/pos-session-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
import {parseLivePurchasingCommand} from "@/lib/retail-wholesale/live-purchasing-command";
import {ProcurementInputError} from "@/lib/retail-wholesale/procurement-command";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
function nc(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  if(!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED})||process.env.RW_LIVE_MASTER_PURCHASING_ENABLED!=="true")return nc(fail("RW_LIVE_DISABLED","Disabled.",503));
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!a.tenantId||!a.branchId||!a.userId||(a.branchRole!=="owner"&&a.branchRole!=="manager"))return nc(fail("RW_FORBIDDEN","Access denied.",403));
  await requirePosApiFeature(a,"stock_management");
  const raw=await req.text();if(raw.length>65536)return nc(fail("RW_INVALID_COMMAND","Invalid command.",422));
  let input:unknown;try{input=JSON.parse(raw);}catch{return nc(fail("RW_INVALID_COMMAND","Invalid JSON.",422));}
  const c=parseLivePurchasingCommand(input);
  if(c.action!=="create_order"&&a.branchRole!=="owner")return nc(fail("RW_FORBIDDEN","Owner required.",403));
  const db=getPrimarySupabaseServiceClient(),scope={p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId};
  let r;
  switch(c.action){
   case "create_warehouse":case "create_supplier":r=await db.rpc("rw_live_master_command_v1",{...scope,p_action:c.action,p_id:c.requestId,p_code:c.code,p_name:c.name});break;
   case "register_sku":r=await db.rpc("rw_live_master_command_v1",{...scope,p_action:c.action,p_id:c.warehouseId,p_code:c.code,p_name:null});break;
   case "create_order":r=await db.rpc("rw_live_create_po_v1",{...scope,p_id:c.requestId,p_order_no:c.orderNo,p_supplier:c.supplierId,p_warehouse:c.warehouseId,p_lines:c.lines});break;
   case "approve_order":r=await db.rpc("rw_live_approve_po_v1",{...scope,p_order:c.orderId});break;
  }
  if(r.error){const code=r.error.message?.split("\n")[0]??"";const allowed=new Set(["RW_MASTER_NOT_ENABLED","RW_PURCHASING_NOT_ENABLED","REQUEST_CONFLICT","SEPARATE_APPROVER_REQUIRED","RW_SKU_NOT_VERIFIED","RW_WAREHOUSE_NOT_FOUND","PURCHASE_ORDER_NOT_FOUND","SUPPLIER_NOT_FOUND","WAREHOUSE_NOT_FOUND","SKU_NOT_REGISTERED","INVALID_PURCHASE_LINE","INVALID_PURCHASE_ORDER","RW_MASTER_INVALID"]);
   if(code==="FORBIDDEN_PROCUREMENT"||code==="RW_THB_REQUIRED")return nc(fail("RW_FORBIDDEN","Access denied.",403));
   if(allowed.has(code)||r.error.code==="23505")return nc(fail(r.error.code==="23505"?"DUPLICATE_RECORD":code,"Command rejected.",409));
   return nc(fail("RW_COMMAND_UNAVAILABLE","Command unavailable.",503));
  }
  return nc(ok(r.data));
 }catch(e){if(e instanceof ProcurementInputError)return nc(fail("RW_INVALID_COMMAND","Invalid command.",422));if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_COMMAND_UNAVAILABLE","Command unavailable.",503));}
}
