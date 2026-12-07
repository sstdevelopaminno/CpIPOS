import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {PosGuardError} from "@/lib/pos-session-guard";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwWarehouseUatAllowed} from "@/lib/retail-wholesale/warehouse-uat-policy";
import {parseProcurementCommand,ProcurementInputError} from "@/lib/retail-wholesale/procurement-command";
import {ok,fail} from "@/lib/http";

export const dynamic="force-dynamic";
class ProcurementError extends Error {
 constructor(public code:string,public status=409){super(code);}
}
function noCache(response:Response){response.headers.set("Cache-Control","private, no-store, max-age=0");return response;}
const known=new Set(["FORBIDDEN_PROCUREMENT","FORBIDDEN_WAREHOUSE","RW_THB_REQUIRED","SUPPLIER_NOT_FOUND","WAREHOUSE_NOT_FOUND","PURCHASE_ORDER_NOT_FOUND","PURCHASE_LINE_NOT_FOUND","SEPARATE_APPROVER_REQUIRED","PURCHASE_OVER_RECEIPT","REQUEST_CONFLICT","DUPLICATE_SKU","SKU_NOT_REGISTERED","INVALID_PURCHASE_LINE","INVALID_PURCHASE_ORDER","INVALID_SUPPLIER","PURCHASE_AMOUNT_OVERFLOW","PURCHASE_TOTAL_MISMATCH","APPROVAL_REQUIRED","RW_SUPPLIER_TERMS_INVALID","RW_SUPPLIER_TERMS_CONFLICT","RW_REQUISITION_INVALID","RW_REQUISITION_NOT_FOUND","RW_REQUISITION_APPROVAL_REQUIRED"]);
function check(error:{code?:string;message?:string}|null){
 if(!error)return;
 if(error.code==="23505")throw new ProcurementError("DUPLICATE_RECORD");
 const code=error.message?.split("\n")[0]??"";
 if(known.has(code))throw new ProcurementError(code,code.startsWith("FORBIDDEN")||code==="RW_THB_REQUIRED"?403:code.endsWith("NOT_FOUND")?404:409);
 throw new ProcurementError("PROCUREMENT_DATABASE_UNAVAILABLE",503);
}
function respond(e:unknown){
 if(e instanceof ProcurementInputError)return noCache(fail(e.message,"Invalid procurement input.",422));
 if(e instanceof ProcurementError)return noCache(fail(e.code,e.code,e.status));
 if(e instanceof PosGuardError)return noCache(fail(e.code,"POS access denied.",e.status));
 const feature=featureGateFail(e);if(feature)return noCache(feature);
 return noCache(fail("PROCUREMENT_UNAVAILABLE","Procurement service unavailable.",503));
}
async function scope(){
 const auth=await getPosApiAuthContext({requiredPermission:"inventory:view"});
 if(!auth.tenantId||!auth.branchId||process.env.RW_PROCUREMENT_UAT_ENABLED!=="true"||
 !rwWarehouseUatAllowed(auth.tenantId,{
 VERCEL_ENV:process.env.VERCEL_ENV,RW_WAREHOUSE_UAT_ENABLED:process.env.RW_WAREHOUSE_UAT_ENABLED,
 RW_WAREHOUSE_UAT_TENANT_ID:process.env.RW_WAREHOUSE_UAT_TENANT_ID,RW_WAREHOUSE_UAT_TENANT_IDS:process.env.RW_WAREHOUSE_UAT_TENANT_IDS,
 NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_WAREHOUSE_UAT_PROJECT_REF:process.env.RW_WAREHOUSE_UAT_PROJECT_REF
 }))throw new ProcurementError("PROCUREMENT_UAT_DISABLED",503);
 await requirePosApiFeature(auth,"stock_management");
 if(await getCustomPosStockUiMode(auth.tenantId)!=="retail_wholesale")throw new ProcurementError("RW_REQUIRED",403);
 if(auth.branchRole!=="owner"&&auth.branchRole!=="manager")throw new ProcurementError("FORBIDDEN_PROCUREMENT",403);
 const db=getPrimarySupabaseServiceClient();
 const common={p_tenant:auth.tenantId,p_branch:auth.branchId,p_actor:auth.userId};
 const access=await db.rpc("rw_require_procurement_actor_candidate",{...common,p_owner:auth.branchRole==="owner"});check(access.error);
 return {db,common,owner:auth.branchRole==="owner"};
}
export async function GET(req:Request){
 try{
  const {db,common,owner}=await scope();
  const url=new URL(req.url),view=url.searchParams.get("view");
  if(view==="lifecycle"||view==="outstanding"){
   if(view==="outstanding"&&!owner)throw new ProcurementError("FORBIDDEN_PROCUREMENT",403);
   const args={t:common.p_tenant,b:common.p_branch,a:common.p_actor};
   const result=view==="lifecycle"?await db.rpc("rw_procurement_lifecycle_read_candidate",args):await db.rpc("rw_ap_outstanding_candidate",args);
   check(result.error);if(!result.data||result.data.checkoutEnabled!==false)throw new ProcurementError("PROCUREMENT_DATABASE_UNAVAILABLE",503);
   return noCache(ok(result.data));
  }
  const pageText=url.searchParams.get("page")??"0";
  if(!/^\d{1,4}$/.test(pageText))throw new ProcurementInputError("INVALID_PAGE");
  const page=Number(pageText);const offset=page*10;
  const t=common.p_tenant,b=common.p_branch;
  const [suppliers,warehouses,skus,orders]=await Promise.all([
   db.from("rw_suppliers").select("id,code,name").eq("tenant_id",t).eq("active",true).order("code").limit(100),
   db.from("rw_warehouses").select("id,code,name").eq("tenant_id",t).eq("active",true).order("code").limit(100),
   db.from("rw_warehouse_balances").select("warehouse_id,sku").eq("tenant_id",t).order("warehouse_id").order("sku").limit(500),
   db.from("rw_purchase_orders").select("id,order_no,supplier_name,warehouse_id,status,net_minor,prepared_by",{count:"exact"}).eq("tenant_id",t).eq("branch_id",b).order("created_at",{ascending:false}).order("id").range(offset,offset+9)
  ]);
  for(const result of [suppliers,warehouses,skus,orders])check(result.error);
  const rows=orders.data??[];
  const ids=rows.map(r=>String(r.id));
  const lines=ids.length?await db.from("rw_purchase_order_lines").select("id,order_id,line_no,sku,quantity,unit_net_minor,net_minor").eq("tenant_id",t).in("order_id",ids).order("line_no").limit(1000):{data:[],error:null};
  check(lines.error);
  const lineRows=lines.data??[];
  const lineIds=lineRows.map(r=>String(r.id));
  const receipts=lineIds.length?await db.from("rw_verified_purchase_lines").select("id,received_quantity,received_cost_minor").eq("tenant_id",t).in("id",lineIds).limit(1000):{data:[],error:null};
  check(receipts.error);
  const byId=new Map((receipts.data??[]).map(r=>[String(r.id),r]));
  return noCache(ok({owner,branchId:b,page,hasNext:(orders.count??0)>offset+10,
   suppliers:suppliers.data??[],warehouses:warehouses.data??[],skus:skus.data??[],
   orders:rows.map(r=>({id:r.id,order_no:r.order_no,supplier_name:r.supplier_name,warehouse_id:r.warehouse_id,status:r.status,net_minor:r.net_minor,
   canApprove:owner&&r.status==="draft"&&r.prepared_by!==common.p_actor,
   lines:lineRows.filter(l=>l.order_id===r.id).map(l=>({...l,received_quantity:byId.get(String(l.id))?.received_quantity??null}))}))}));
 }catch(e){return respond(e);}
}
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")
   throw new ProcurementError("ORIGIN_FORBIDDEN",403);
  const {db,common,owner}=await scope();
  const raw=await req.text();if(raw.length>65536)throw new ProcurementInputError("INVALID_PROCUREMENT_COMMAND");
  let input:unknown;try{input=JSON.parse(raw);}catch{throw new ProcurementInputError("INVALID_PROCUREMENT_COMMAND");}
  const c=parseProcurementCommand(input);
  if(!["create_order","create_requisition","convert_requisition"].includes(c.action)&&!owner)throw new ProcurementError("FORBIDDEN_PROCUREMENT",403);
  let result;
  switch(c.action){
   case "create_supplier":result=await db.rpc("rw_create_supplier_candidate",{...common,p_id:c.requestId,p_code:c.code,p_name:c.name});break;
   case "create_order":result=await db.rpc("rw_create_purchase_order_candidate",{...common,p_id:c.requestId,p_order_no:c.orderNo,p_supplier:c.supplierId,p_warehouse:c.warehouseId,p_lines:c.lines});break;
   case "save_supplier_terms":result=await db.rpc("rw_supplier_terms_save_candidate",{t:common.p_tenant,b:common.p_branch,a:common.p_actor,s:c.supplierId,p_revision:c.revision,p_days:c.termDays});break;
   case "create_requisition":result=await db.rpc("rw_requisition_create_candidate",{t:common.p_tenant,b:common.p_branch,a:common.p_actor,p_id:c.requestId,s:c.supplierId,w:c.warehouseId,p_revision:c.termsRevision,p_reason:c.reason,p_lines:c.lines});break;
   case "approve_requisition":result=await db.rpc("rw_requisition_approve_candidate",{t:common.p_tenant,b:common.p_branch,a:common.p_actor,p_id:c.requisitionId});break;
   case "convert_requisition":result=await db.rpc("rw_requisition_convert_candidate",{t:common.p_tenant,b:common.p_branch,a:common.p_actor,p_id:c.requisitionId,p_order:c.requestId,p_no:c.orderNo});break;
   case "approve_order":result=await db.rpc("rw_approve_purchase_order_candidate",{...common,p_order:c.orderId});break;
   case "receive_line":result=await db.rpc("rw_receive_approved_po_candidate",{...common,p_order:c.orderId,p_line:c.lineId,p_request:c.requestId,p_quantity:c.quantity});break;
  }
  check(result.error);return noCache(ok(result.data));
 }catch(e){return respond(e);}
}
