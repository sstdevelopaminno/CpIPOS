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
function checkRead(e:unknown){if(e)throw new Error("RW_READ_FAILED");}
export async function GET(req:Request){
 try{
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED})||process.env.RW_LIVE_MASTER_PURCHASING_ENABLED!=="true")return nc(fail("RW_LIVE_DISABLED","Disabled.",503));
  if(!a.tenantId||!a.branchId||!a.userId||(a.branchRole!=="owner"&&a.branchRole!=="manager"))return nc(fail("RW_FORBIDDEN","Access denied.",403));
  await requirePosApiFeature(a,"stock_management");
  const db=getPrimarySupabaseServiceClient(),common={p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId},owner=a.branchRole==="owner";
  const access=await db.rpc("rw_require_live_actor_v1",{...common,p_owner:false});
  if(access.error)return nc(fail("RW_SCOPE_UNAVAILABLE","Access not verified.",403));
  const gate=await db.from("rw_live_branch_release").select("stage,master_data_enabled,purchasing_enabled,goods_receipt_enabled").eq("tenant_id",a.tenantId).eq("branch_id",a.branchId).maybeSingle();
  if(gate.error)return nc(fail("RW_COMMAND_UNAVAILABLE","Release gate unavailable.",503));
  if(gate.data?.stage!=="readiness")return nc(fail("RW_NOT_ENROLLED","Branch not enrolled.",403));
  const masterEnabled=owner&&gate.data.master_data_enabled===true,purchasingEnabled=gate.data.purchasing_enabled===true;
  if(!masterEnabled&&!purchasingEnabled)return nc(fail("RW_LIVE_DISABLED","Operations disabled.",503));
  if([...new URL(req.url).searchParams.keys()].some(k=>k!=="page"))return nc(fail("RW_INVALID_SCOPE","Use current session.",422));
  const pageText=new URL(req.url).searchParams.get("page")??"0";
  if(!/^\d{1,4}$/.test(pageText))throw new ProcurementInputError("INVALID_PAGE");
  const page=Number(pageText);const offset=page*10;
  const t=common.p_tenant,b=common.p_branch;
  const [suppliers,warehouses,skus,orders]=await Promise.all([
   db.from("rw_suppliers").select("id,code,name").eq("tenant_id",t).eq("active",true).order("code").limit(100),
   db.from("rw_warehouses").select("id,code,name").eq("tenant_id",t).eq("active",true).order("code").limit(100),
   db.from("rw_warehouse_balances").select("warehouse_id,sku").eq("tenant_id",t).order("warehouse_id").order("sku").limit(500),
   db.from("rw_purchase_orders").select("id,order_no,supplier_name,warehouse_id,status,net_minor,prepared_by",{count:"exact"}).eq("tenant_id",t).eq("branch_id",b).order("created_at",{ascending:false}).order("id").range(offset,offset+9)
  ]);
  for(const result of [suppliers,warehouses,skus,orders])checkRead(result.error);
  const rows=orders.data??[];
  const ids=rows.map(r=>String(r.id));
  const lines=ids.length?await db.from("rw_purchase_order_lines").select("id,order_id,line_no,sku,quantity,unit_net_minor,net_minor").eq("tenant_id",t).in("order_id",ids).order("line_no").limit(1000):{data:[],error:null};
  checkRead(lines.error);
  const lineRows=lines.data??[];
  const lineIds=lineRows.map(r=>String(r.id));
  const receipts=lineIds.length?await db.from("rw_verified_purchase_lines").select("id,received_quantity,received_cost_minor").eq("tenant_id",t).in("id",lineIds).limit(1000):{data:[],error:null};
  checkRead(receipts.error);
  const byId=new Map((receipts.data??[]).map(r=>[String(r.id),r]));
  return nc(ok({owner,masterEnabled,purchasingEnabled,receiptEnabled:owner&&purchasingEnabled&&gate.data.goods_receipt_enabled===true&&process.env.RW_LIVE_GOODS_RECEIPT_ENABLED==="true",branchId:b,page,hasNext:(orders.count??0)>offset+10,
   suppliers:suppliers.data??[],warehouses:warehouses.data??[],skus:skus.data??[],
   orders:rows.map(r=>({id:r.id,order_no:r.order_no,supplier_name:r.supplier_name,warehouse_id:r.warehouse_id,status:r.status,net_minor:r.net_minor,
   canApprove:purchasingEnabled&&owner&&r.status==="draft"&&r.prepared_by!==common.p_actor,
   lines:lineRows.filter(l=>l.order_id===r.id).map(l=>({...l,received_quantity:byId.get(String(l.id))?.received_quantity??null}))}))}));
 }catch(e){if(e instanceof ProcurementInputError)return nc(fail("RW_INVALID_COMMAND","Invalid request.",422));if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_COMMAND_UNAVAILABLE","Read unavailable.",503));}
}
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
   case "receive_line":
    if(process.env.RW_LIVE_GOODS_RECEIPT_ENABLED!=="true")return nc(fail("RW_GR_NOT_ENABLED","Goods receipt disabled.",503));
    r=await db.rpc("rw_live_receive_po_v1",{...scope,p_order:c.orderId,p_line:c.lineId,p_request:c.requestId,p_quantity:c.quantity,p_evidence:c.evidenceRef});break;
  }
  if(!r)return nc(fail("RW_INVALID_COMMAND","Unsupported live purchasing command.",422));
  if(r.error){const code=r.error.message?.split("\n")[0]??"";const allowed=new Set(["RW_MASTER_NOT_ENABLED","RW_PURCHASING_NOT_ENABLED","REQUEST_CONFLICT","SEPARATE_APPROVER_REQUIRED","RW_SKU_NOT_VERIFIED","RW_WAREHOUSE_NOT_FOUND","PURCHASE_ORDER_NOT_FOUND","SUPPLIER_NOT_FOUND","WAREHOUSE_NOT_FOUND","SKU_NOT_REGISTERED","INVALID_PURCHASE_LINE","INVALID_PURCHASE_ORDER","RW_MASTER_INVALID","RW_GR_NOT_ENABLED","RW_GR_EVIDENCE_REUSED","PURCHASE_OVER_RECEIPT","PURCHASE_LINE_NOT_FOUND","RW_GR_SOURCE_MISMATCH","INVALID_PURCHASE_RECEIPT"]);
   if(code==="FORBIDDEN_PROCUREMENT"||code==="RW_THB_REQUIRED")return nc(fail("RW_FORBIDDEN","Access denied.",403));
   if(allowed.has(code)||r.error.code==="23505")return nc(fail(r.error.code==="23505"?"DUPLICATE_RECORD":code,"Command rejected.",409));
   return nc(fail("RW_COMMAND_UNAVAILABLE","Command unavailable.",503));
  }
  return nc(ok(r.data));
 }catch(e){if(e instanceof ProcurementInputError)return nc(fail("RW_INVALID_COMMAND","Invalid command.",422));if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_COMMAND_UNAVAILABLE","Command unavailable.",503));}
}
