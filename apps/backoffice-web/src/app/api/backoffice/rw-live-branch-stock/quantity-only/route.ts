import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {rwBranchStockEnvironmentAllowed,rwBranchStockReleaseAllowed} from "@/lib/retail-wholesale/branch-stock-adjustment";
import {isRwOpeningProductId,parseRwQuantityOnlyCommand,parseRwQuantityOnlyBulk,recoveredOpeningQuantity} from "@/lib/retail-wholesale/quantity-only-opening";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const disabled=()=>nc(fail("RW_QUANTITY_ONLY_OPENING_NOT_ENABLED","Quantity-only opening is not enabled.",503));
const deny=()=>nc(fail("RW_FORBIDDEN","Access denied.",403));
const unavailable=()=>nc(fail("RW_QUANTITY_ONLY_UNAVAILABLE","Opening recovery is unavailable.",503));
async function context(){
 if(process.env.RW_QUANTITY_ONLY_OPENING_ENABLED!=="true"||!rwBranchStockEnvironmentAllowed({
  VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,
  RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED,RW_CATALOG_ENABLED:process.env.RW_CATALOG_ENABLED,
  RW_LIVE_BRANCH_STOCK_ENABLED:process.env.RW_LIVE_BRANCH_STOCK_ENABLED,RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED:process.env.RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED,RATE_LIMIT_BACKEND:process.env.RATE_LIMIT_BACKEND,
  rateLimitConfigured:!!(process.env.UPSTASH_REDIS_REST_URL?.trim()&&process.env.UPSTASH_REDIS_REST_TOKEN?.trim())
 }))return {allowed:false,error:disabled()} as const;
 const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
 if(!a.tenantId||!a.branchId||!a.userId||!["owner","manager"].includes(a.branchRole??"")||await getCustomPosStockUiMode(a.tenantId,{strictWrite:true})!=="retail_wholesale")return {allowed:false,error:deny()} as const;
 await requirePosApiFeature(a,"stock_management");
 const db=getPrimarySupabaseServiceClient(),common={p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId};
 const actor=await db.rpc("rw_require_live_actor_v1",{...common,p_owner:false});
 if(actor.error)return {allowed:false,error:deny()} as const;
 const gate=await db.from("rw_live_branch_release").select("stage,catalog_enabled,branch_stock_adjustment_enabled,quantity_only_opening_enabled,quantity_only_cost_resolution_enabled").eq("tenant_id",a.tenantId).eq("branch_id",a.branchId).maybeSingle();
 if(gate.error||!rwBranchStockReleaseAllowed(gate.data)||gate.data?.quantity_only_opening_enabled!==true)return {allowed:false,error:disabled()} as const;
 return {allowed:true,db,common,costResolutionEnabled:gate.data?.quantity_only_cost_resolution_enabled===true} as const;
}
type Scope=Extract<Awaited<ReturnType<typeof context>>,{allowed:true}>;
async function product(s:Scope,id:string){
 return s.db.from("products").select("id,sku,name,sell_unit,metadata,updated_at")
 .eq("tenant_id",s.common.p_tenant).eq("branch_id",s.common.p_branch).eq("id",id)
 .eq("is_active",true).is("deleted_at",null).maybeSingle();
}
const rejected=new Set(["RW_STOCK_REQUEST_CONFLICT","RW_STOCK_PRODUCT_NOT_FOUND","RW_STOCK_PRODUCT_CONFLICT","RW_STOCK_MAPPING_REVIEW","RW_STOCK_VALUATION_REVIEW","RW_OPENING_BALANCE_NOT_ALLOWED","RW_OPENING_NOT_PENDING","RW_OPENING_EVIDENCE_MISMATCH","RW_OPENING_MANIFEST_NOT_APPROVED","RW_OPENING_MANIFEST_MISMATCH"]);
function rpcError(message:string|undefined){
 const code=message?.split("\n")[0]??"";
 if(["RW_FORBIDDEN","FORBIDDEN_PROCUREMENT","RW_THB_REQUIRED"].includes(code))return deny();
 if(code==="RW_QUANTITY_ONLY_OPENING_NOT_ENABLED")return disabled();
 if(code==="RW_QUANTITY_ONLY_COST_NOT_ENABLED")return nc(fail(code,"Opening cost resolution is not enabled.",503));
 if(["RW_INVALID_QUANTITY_ONLY_COST","RW_INVALID_QUANTITY_ONLY_OPENING","RW_INVALID_QUANTITY_ONLY_BULK"].includes(code))return nc(fail(code,"Invalid opening recovery.",422));
 if(rejected.has(code))return nc(fail(code,"Opening recovery rejected.",409));
 return unavailable();
}
export async function GET(req:Request){
 try{
  const scope=await context();if(!scope.allowed)return scope.error;
  const params=new URL(req.url).searchParams;
  if(params.get("view")==="valuation"){
   const result=await scope.db.rpc("rw_opening_valuation_status_v1",scope.common);
   if(result.error)return rpcError(result.error.message);
   return nc(ok(result.data));
  }
  const id=params.get("productId");
  if(!isRwOpeningProductId(id))return nc(fail("RW_INVALID_QUANTITY_ONLY_COMMAND","Invalid product.",422));
  const item=await product(scope,id);
  if(item.error)return unavailable();
  if(!item.data)return nc(fail("RW_STOCK_PRODUCT_NOT_FOUND","Product not found in this branch.",404));
  const common=scope.common,db=scope.db;
  const opened=await db.from("rw_quantity_only_openings_v1").select("quantity").eq("tenant_id",common.p_tenant).eq("branch_id",common.p_branch).eq("product_id",id).maybeSingle();
  const resolved=await db.from("rw_quantity_only_resolutions_v1").select("unit_cost").eq("tenant_id",common.p_tenant).eq("branch_id",common.p_branch).eq("product_id",id).maybeSingle();
  if(opened.error||resolved.error||(resolved.data&&!opened.data))return unavailable();
  const row=item.data;
  return nc(ok({productId:row.id,sku:row.sku,name:row.name,sellUnit:row.sell_unit,expectedUpdatedAt:row.updated_at,
   recoveredQuantity:recoveredOpeningQuantity(row.metadata,row.sell_unit),openingQuantity:opened.data?.quantity??null,
   valuationStatus:resolved.data?"valued":opened.data?"pending_cost":"not_opened",unitCost:resolved.data?.unit_cost??null,costResolutionEnabled:scope.costResolutionEnabled}));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??unavailable());}
}
// Reject inconsistent success evidence without inventing a confirmed posting.
function openingResultMatches(value:unknown,productId:string,quantity:number):boolean{
 if(!value||typeof value!=="object"||Array.isArray(value))return false;
 const d=value as Record<string,unknown>;
 return d.product_id===productId&&isRwOpeningProductId(d.movement_id)&&typeof d.duplicate_request==="boolean"&&
  d.valuation_status==="pending_cost"&&d.quantity_before===0&&d.quantity_after===quantity&&
  d.unit_cost_before===null&&d.value_before===null&&d.unit_cost_after===null&&d.value_after===null;
}
function resolvedValueMatches(quantity:number,unitCost:number,value:unknown):boolean{
 const cents=Math.round(unitCost*100),total=quantity*cents;
 return Number.isSafeInteger(cents)&&cents>0&&Number.isSafeInteger(total)&&total>0&&
  typeof value==="number"&&Number.isFinite(value)&&value===total/100&&Math.round(value*100)===total;
}
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  const scope=await context();if(!scope.allowed)return scope.error;
  const {common,db}=scope;
  let input:unknown;
  try{const raw=await req.text();if(raw.length>32768)throw Error();input=JSON.parse(raw);}catch{return nc(fail("RW_INVALID_QUANTITY_ONLY_COMMAND","Invalid opening recovery.",422));}
  if(input&&typeof input==="object"&&"operation" in input&&input.operation==="bulk_open"){
   let bulk;try{bulk=parseRwQuantityOnlyBulk(input);}catch{return nc(fail("RW_INVALID_QUANTITY_ONLY_BULK","Invalid bulk opening recovery.",422));}
   if(bulk.branchId!==common.p_branch)return nc(fail("RW_BRANCH_SESSION_REQUIRED","Switch to the target branch session.",403));
   const result=await db.rpc("rw_quantity_only_open_bulk_v1",{...common,p_rows:bulk.rows});
   if(result.error)return rpcError(result.error.message);
   const d=result.data;
   if(!d||d.row_count!==bulk.rows.length||!Array.isArray(d.results)||d.results.length!==bulk.rows.length)return unavailable();
   const expected=new Map(bulk.rows.map(row=>[row.productId,row.quantity]));
   const seen=new Set<string>();
   for(const row of d.results){
    if(!row||typeof row!=="object"||!isRwOpeningProductId(row.product_id)||seen.has(row.product_id))return unavailable();
    const quantity=expected.get(row.product_id);
    if(quantity===undefined||!openingResultMatches(row,row.product_id,quantity))return unavailable();
    seen.add(row.product_id);
   }
   return nc(ok(d));
  }
  let c;try{c=parseRwQuantityOnlyCommand(input);}catch{return nc(fail("RW_INVALID_QUANTITY_ONLY_COMMAND","Invalid opening recovery.",422));}
  if(c.branchId!==common.p_branch)return nc(fail("RW_BRANCH_SESSION_REQUIRED","Switch to the target branch session.",403));
  if(c.operation==="resolve"&&!scope.costResolutionEnabled)return rpcError("RW_QUANTITY_ONLY_COST_NOT_ENABLED");
  const item=await product(scope,c.productId);
  if(item.error)return unavailable();
  if(!item.data)return nc(fail("RW_STOCK_PRODUCT_NOT_FOUND","Product not found in this branch.",404));
  if(item.data.sell_unit!==c.sellUnit)return nc(fail("RW_STOCK_PRODUCT_CONFLICT","Selling unit changed.",409));
  if(c.operation==="open"&&recoveredOpeningQuantity(item.data.metadata,c.sellUnit)!==c.quantity)return nc(fail("RW_OPENING_EVIDENCE_MISMATCH","Recovered count does not match.",409));
  // Never accept tenant, actor or approver from browser. Source reference is explicitly
  // an operator attestation, not a fabricated PIN or invoice verification.
  const args={...common,p_product:c.productId,p_request:c.requestId,p_expected_updated_at:c.expectedUpdatedAt,p_evidence:c.evidence};
  const result=c.operation==="open"
   ?await db.rpc("rw_quantity_only_opening_v1",{...args,p_quantity:c.quantity,p_approver:common.p_actor})
   :await db.rpc("rw_quantity_only_resolve_cost_v1",{...args,p_unit_cost:c.unitCost});
  if(result.error)return rpcError(result.error.message);
  // An ambiguous/malformed RPC result is not a confirmed stock or cost posting.
  // Preserve the original request ID on client retry; never report a false success.
  const d=result.data;
  if(!d||typeof d!=="object"||Array.isArray(d)||d.product_id!==c.productId||
   !isRwOpeningProductId(d.movement_id)||typeof d.duplicate_request!=="boolean"||
   !Number.isSafeInteger(d.quantity_after)||d.quantity_after<1)return unavailable();
  if(c.operation==="open"){
   if(!openingResultMatches(d,c.productId,c.quantity))return unavailable();
  }else if(d.valuation_status!=="valued"||d.quantity_before!==d.quantity_after||
   d.unit_cost_before!==null||d.value_before!==null||d.unit_cost_after!==c.unitCost||
   !resolvedValueMatches(d.quantity_after,c.unitCost,d.value_after))return unavailable();
  return nc(ok(d));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??unavailable());}
}
