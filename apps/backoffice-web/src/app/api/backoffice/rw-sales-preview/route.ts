import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError,requirePosSession} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwSalesPreviewAllowed} from "@/lib/retail-wholesale/sales-preview-policy";
import {mapCatalogRule} from "@/lib/retail-wholesale/sales-preview";
import {parseRwPriceConfig,mergeRwPriceConfig,rwUuid} from "@/lib/retail-wholesale/canonical-boundary";
import {ok,fail} from "@/lib/http";
import {optionalExecutiveSource,parseExecutiveSales,parseExecutiveAr,parseExecutiveAp,parseExecutiveWarehouse,parseExecutiveNativeCash} from "@/lib/retail-wholesale/executive-dashboard";
import {parseRwCreditSave,parseRwCreditFulfill,parseRwArPayment} from "@/lib/retail-wholesale/credit-receivable";
import {parseRwQuotationCreate,parseRwQuotationConvert} from "@/lib/retail-wholesale/quotation";
import {parseRwPromotionConfig,parseRwMemberSearch,parseRwMemberSearchResults} from "@/lib/retail-wholesale/promotion-persistence";
import {parseRwTierSave,RW_TIER_KEY} from "@/lib/retail-wholesale/tier-persistence";
export const dynamic="force-dynamic";
class BoundaryError extends Error{constructor(public code:string,public status=409){super(code);}}
function nc(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
function response(e:unknown){if(e instanceof BoundaryError)return nc(fail(e.code,e.code,e.status));if(e instanceof PosGuardError)return nc(fail(e.code,"POS access denied.",e.status));const f=featureGateFail(e);return nc(f??fail("RW_BOUNDARY_UNAVAILABLE","RW boundary unavailable.",503));}
async function scope(){
 const a=await getPosApiAuthContext({requiredPermissions:["sale:create","inventory:view"]});
 if(!a.tenantId||!a.branchId||!rwSalesPreviewAllowed(a.tenantId,{RW_SALES_UI_UAT_ENABLED:process.env.RW_SALES_UI_UAT_ENABLED,VERCEL_ENV:process.env.VERCEL_ENV,RW_WAREHOUSE_UAT_ENABLED:process.env.RW_WAREHOUSE_UAT_ENABLED,RW_WAREHOUSE_UAT_TENANT_ID:process.env.RW_WAREHOUSE_UAT_TENANT_ID,RW_WAREHOUSE_UAT_TENANT_IDS:process.env.RW_WAREHOUSE_UAT_TENANT_IDS,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_WAREHOUSE_UAT_PROJECT_REF:process.env.RW_WAREHOUSE_UAT_PROJECT_REF}))throw new BoundaryError("RW_SALES_PREVIEW_DISABLED",503);
 if((a.branchRole!=="owner"&&a.branchRole!=="manager")||await getCustomPosStockUiMode(a.tenantId)!=="retail_wholesale")throw new BoundaryError("RW_FORBIDDEN",403);
 await requirePosApiFeature(a,"stock_management");
 const db=getPrimarySupabaseServiceClient();
 const access=await db.rpc("rw_require_procurement_actor_candidate",{p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId,p_owner:false});
 if(access.error)throw new BoundaryError("RW_SCOPE_UNAVAILABLE",403);
 return {a,db,t:a.tenantId,b:a.branchId};
}
// A pending actual carrying cost must not be reported as a complete zero-cost COGS.
async function requireCompleteOpeningValuation(db:ReturnType<typeof getPrimarySupabaseServiceClient>,t:string,b:string){
 const pending=await db.from("products").select("id",{count:"exact",head:true}).eq("tenant_id",t).eq("branch_id",b).eq("metadata->>rw_opening_valuation_status","pending_cost");
 if(pending.error||typeof pending.count!=="number")throw new BoundaryError("RW_OPENING_VALUATION_UNAVAILABLE",503);
 if(pending.count>0)throw new BoundaryError("RW_OPENING_VALUATION_INCOMPLETE",409);
}
export async function GET(req:Request){try{
 const {a,db,t,b}=await scope();
 const url=new URL(req.url),view=url.searchParams.get("view")??"catalog";
 if(view==="executive-dashboard"){
  if(a.branchRole!=="owner")throw new BoundaryError("RW_FORBIDDEN",403);
  await requireCompleteOpeningValuation(db,t,b);
  const from=url.searchParams.get("from"),to=url.searchParams.get("to");
  const valid=(s:string|null):s is string=>s!==null&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
  if([...url.searchParams.keys()].some(k=>!["view","from","to"].includes(k))||!valid(from)||!valid(to)||Date.parse(to)<Date.parse(from)||Date.parse(to)-Date.parse(from)>366*86400000)throw new BoundaryError("RW_PROFIT_DATE_INVALID",422);
  const sources=await Promise.allSettled([
   db.rpc("rw_executive_sales_candidate",{t,b,a:a.userId,p_from:from,p_to:to}),
   db.rpc("rw_ar_aging_candidate",{t,b,a:a.userId}),
   db.rpc("rw_ap_outstanding_candidate",{t,b,a:a.userId}),
   db.rpc("rw_warehouse_dashboard_candidate",{t,b,a:a.userId,p_warehouse:null,p_page:0}),
   db.rpc("rw_native_cash_originals_candidate",{t,b,a:a.userId,p_from:from,p_to:to})
  ]);
  const value=(i:number):unknown=>{const s=sources[i];return s?.status==="fulfilled"&&!s.value.error?s.value.data:null;};
  const sales=optionalExecutiveSource(value(0),v=>parseExecutiveSales(v,b,from,to)),ar=optionalExecutiveSource(value(1),parseExecutiveAr),ap=optionalExecutiveSource(value(2),parseExecutiveAp),warehouse=optionalExecutiveSource(value(3),parseExecutiveWarehouse);
  return nc(ok({source:"rw_executive_candidate",branchId:b,from,to,checkoutEnabled:false,nativeSales:optionalExecutiveSource(value(4),v=>parseExecutiveNativeCash(v,b,from,to)),sales,ar,ap,warehouse}));
 }
 if(view==="credit-profitability"){
  if(a.branchRole!=="owner")throw new BoundaryError("RW_FORBIDDEN",403);
  await requireCompleteOpeningValuation(db,t,b);
  const from=url.searchParams.get("from"),to=url.searchParams.get("to");
  const valid=(s:string|null):s is string=>s!==null&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
  if(!valid(from)||!valid(to)||Date.parse(to)<Date.parse(from)||Date.parse(to)-Date.parse(from)>366*86400000)throw new BoundaryError("RW_PROFIT_DATE_INVALID",422);
  const result=await db.rpc("rw_credit_profitability_candidate",{t,b,a:a.userId,p_from:from,p_to:to});
  if(result.error||!result.data||result.data.checkoutEnabled!==false||result.data.canonicalGlPosted!==false)throw new BoundaryError("RW_PROFIT_UNAVAILABLE",503);
  return nc(ok(result.data));
 }
 if(view==="ar-documents"||view==="ar-statement"){
  if(a.branchRole!=="owner")throw new BoundaryError("RW_FORBIDDEN",403);
  let id:string;try{id=rwUuid(url.searchParams.get("id")).toLowerCase();}catch{throw new BoundaryError("RW_INVALID_ID",422);}
  const result=view==="ar-documents"?await db.rpc("rw_ar_documents_candidate",{t,b,a:a.userId,p_id:id}):await db.rpc("rw_ar_statement_candidate",{t,b,a:a.userId,m:id});
  if(result.error||!result.data||result.data.checkoutEnabled!==false)throw new BoundaryError("RW_AR_UNAVAILABLE",503);
  return nc(ok(result.data));
 }
 if(["credit-account","receivable","ar-aging"].includes(view)){
  if(a.branchRole!=="owner")throw new BoundaryError("RW_FORBIDDEN",403);
  let id:string|null=null;
  if(view!=="ar-aging"){try{id=rwUuid(url.searchParams.get("id")).toLowerCase();}catch{throw new BoundaryError("RW_INVALID_ID",422);}}
  const result=view==="ar-aging"?await db.rpc("rw_ar_aging_candidate",{t,b,a:a.userId}):view==="credit-account"?await db.rpc("rw_credit_account_read_candidate",{t,b,a:a.userId,m:id}):await db.rpc("rw_receivable_read_candidate",{t,b,a:a.userId,p_id:id});
  if(result.error||!result.data||result.data.checkoutEnabled!==false)throw new BoundaryError("RW_AR_UNAVAILABLE",503);
  return nc(ok(result.data));
 }
 if(view==="quotation"){
  if(a.branchRole!=="owner")throw new BoundaryError("RW_FORBIDDEN",403);
  let id:string;try{id=rwUuid(url.searchParams.get("id"));}catch{throw new BoundaryError("RW_INVALID_ID",422);}
  const result=await db.rpc("rw_quotation_read_candidate",{t,b,a:a.userId,p_id:id});
  if(result.error)throw new BoundaryError("RW_QUOTATION_READ_FAILED",409);
  if(result.data?.salesOrder){
   const state=await db.rpc("rw_order_lifecycle_state_candidate",{t,b,a:a.userId,p_id:id});
   if(state.error||!state.data)throw new BoundaryError("RW_ORDER_STATE_UNAVAILABLE",503);
   return nc(ok({...result.data,lifecycle:state.data}));
  }
  return nc(ok({...result.data,lifecycle:null}));
 }
 if(view==="promotion-config"){
  const result=await db.rpc("rw_promotion_config_read_candidate",{t,b,a:a.userId});
  if(result.error)throw new BoundaryError("RW_PROMOTION_CONFIG_UNAVAILABLE",503);
  return nc(ok({...parseRwPromotionConfig(result.data),checkoutEnabled:false}));
 }
 if(view==="readiness"){
  const session=await requirePosSession();
  if(session.session.tenant_id!==t||session.session.branch_id!==b||session.session.user_id!==a.userId)throw new BoundaryError("RW_SCOPE_UNAVAILABLE",403);
  // No fallback to another cashier's shift, no session mutation.
  const shift=session.session.shift_id?await db.from("shifts").select("id,status,device_code").eq("tenant_id",t).eq("branch_id",b).eq("id",session.session.shift_id).maybeSingle():{data:null,error:null};
  if(shift.error)throw new BoundaryError("RW_SHIFT_QUERY_FAILED",503);
  const member=await db.from("mobile_members").select("id",{count:"exact",head:true}).eq("tenant_id",t).eq("branch_id",b).is("deleted_at",null).eq("status","active");
  // A member count is not proof of approved customer credit or CRM synchronization.
  return nc(ok({shiftOpen:shift.data?.status==="open"&&(!session.session.device_code||shift.data.device_code===session.session.device_code),memberCount:member.error?null:member.count??0,canonicalSales:"/api/pos/sales",canonicalPayments:"/api/pos/payments",canonicalMembers:"/api/pos/members",checkoutEnabled:false}));
 }
 if(view==="order"){
  let id:string;try{id=rwUuid(url.searchParams.get("orderId"));}catch{throw new BoundaryError("RW_INVALID_ID",422);}
  const order=await db.from("orders").select("id,order_no,status,shift_id,subtotal,discount_amount,tax_total,grand_total,paid_total").eq("tenant_id",t).eq("branch_id",b).eq("id",id).maybeSingle();
  if(order.error)throw new BoundaryError("RW_ORDER_QUERY_FAILED",503);
  if(!order.data)throw new BoundaryError("RW_ORDER_NOT_FOUND",404);
  const lines=await db.from("order_items").select("id,product_id,quantity,unit_price,line_total",{count:"exact"}).eq("tenant_id",t).eq("branch_id",b).eq("order_id",id).limit(501);
  if(lines.error||(lines.count??0)>500)throw new BoundaryError("RW_ORDER_LINES_UNAVAILABLE",503);
  // Read persisted totals only; never infer GL, payment evidence or refund completion.
  return nc(ok({order:order.data,lines:lines.data??[],readOnly:true,glVerified:false,refundVerified:false}));
 }
 if(view!=="catalog")throw new BoundaryError("RW_INVALID_VIEW",422);
 const r=await db.from("products").select("id,sku,name,price,metadata,updated_at",{count:"exact"}).eq("tenant_id",t).eq("branch_id",b).eq("is_active",true).is("deleted_at",null).order("sku").order("id").limit(501);
 if(r.error)throw new BoundaryError("RW_CATALOG_UNAVAILABLE",503);
 if((r.count??0)>500)throw new BoundaryError("RW_CATALOG_LIMIT",422);
 const rules=(r.data??[]).flatMap(row=>{const rule=mapCatalogRule(row);return rule?[{...rule,revision:row.updated_at}]:[];});
 return nc(ok({rules,excluded:(r.data??[]).length-rules.length,readOnly:true,checkoutEnabled:false,canConfigure:a.branchRole==="owner"}));
 }catch(e){return response(e);}}
// Only persistent metadata settings in an explicitly isolated preview project.
export async function POST(req:Request){try{
 if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")throw new BoundaryError("ORIGIN_FORBIDDEN",403);
 const {a,db,t,b}=await scope();
 const memberSearch=new URL(req.url).searchParams.get("view")==="member-search";
 if(!memberSearch&&a.branchRole!=="owner")throw new BoundaryError("RW_FORBIDDEN",403);
 const promotion=new URL(req.url).searchParams.get("view")==="promotion-config";
 const documentView=new URL(req.url).searchParams.get("view");
 const maxBytes=memberSearch?1024:promotion?262144:documentView==="quotation-create"?65536:4096;
 const reader=req.body?.getReader();if(!reader)throw new BoundaryError("RW_INVALID_INPUT",422);
 let raw="",bytes=0;const decoder=new TextDecoder("utf-8",{fatal:true});
 try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>maxBytes){await reader.cancel();throw new BoundaryError("RW_INVALID_INPUT",422);}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
 let payload:unknown;try{payload=JSON.parse(raw);}catch{throw new BoundaryError("RW_INVALID_INPUT",422);}
 if(documentView==="ar-collection"){
  const v=payload as Record<string,unknown>|null;
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==4||["id","requestId","note","followUpOn"].some(k=>!Object.hasOwn(v,k))||typeof v.note!=="string"||v.note.trim().length<3||v.note.trim().length>300)throw new BoundaryError("RW_AR_INVALID",422);
  const day=v.followUpOn;
  if(day!==null&&(typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day))throw new BoundaryError("RW_AR_INVALID",422);
  let id:string,requestId:string;try{id=rwUuid(v.id).toLowerCase();requestId=rwUuid(v.requestId).toLowerCase();}catch{throw new BoundaryError("RW_AR_INVALID",422);}
  const result=await db.rpc("rw_ar_collection_save_candidate",{t,b,a:a.userId,p_id:id,p_request:requestId,p_note:v.note.trim(),p_follow:day});
  if(result.error||!result.data||result.data.checkoutEnabled!==false||result.data.quotationId!==id)throw new BoundaryError("RW_AR_COLLECTION_UNCONFIRMED",409);
  return nc(ok(result.data));
 }
 if(documentView==="credit-save"||documentView==="credit-fulfill"||documentView==="ar-payment"){
  let result;
  if(documentView==="credit-save"){
   let x;try{x=parseRwCreditSave(payload);}catch{throw new BoundaryError("RW_AR_INVALID",422);}
   result=await db.rpc("rw_credit_account_save_candidate",{t,b,a:a.userId,m:x.memberId,p_revision:x.revision,p_limit:x.limitMinor,p_days:x.termDays,p_enabled:x.enabled});
  }else if(documentView==="credit-fulfill"){
   let x;try{x=parseRwCreditFulfill(payload);}catch{throw new BoundaryError("RW_AR_INVALID",422);}
   result=await db.rpc("rw_credit_fulfill_candidate",{t,b,a:a.userId,p_id:x.id,p_revision:x.revision,p_evidence:x.evidence});
  }else{
   let x;try{x=parseRwArPayment(payload);}catch{throw new BoundaryError("RW_AR_INVALID",422);}
   result=await db.rpc("rw_receivable_pay_candidate",{t,b,a:a.userId,p_id:x.id,p_request:x.requestId,p_amount:x.amountMinor,p_method:x.method,p_evidence:x.evidence});
  }
  if(result.error){const code=result.error.message?.split("\n")[0]??"";if(["RW_CREDIT_LIMIT_EXCEEDED","RW_CREDIT_DISABLED","RW_CREDIT_CONFLICT","RW_CREDIT_ISSUE_CONFLICT","RW_CREDIT_MEMBER_DENIED","RW_CREDIT_ORDER_NOT_RESERVED","RW_AR_PAYMENT_CONFLICT","RW_AR_OVERPAYMENT","RW_AR_EVIDENCE_DUPLICATE","RW_AR_NOT_FOUND","RW_AR_PERIOD_CLOSED"].includes(code))throw new BoundaryError(code,409);throw new BoundaryError("RW_AR_UNAVAILABLE",503);}
  if(!result.data||result.data.checkoutEnabled!==false)throw new BoundaryError("RW_AR_UNAVAILABLE",503);
  return nc(ok(result.data));
 }
 if(documentView==="quotation-accept"||documentView==="order-lifecycle"){
  const v=payload as Record<string,unknown>|null;
  const keys=documentView==="quotation-accept"?["id","evidence"]:["id","action","evidence"];
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k))||typeof v.evidence!=="string"||v.evidence.trim().length<3||v.evidence.trim().length>300)throw new BoundaryError("RW_DOCUMENT_ACTION_INVALID",422);
  let id:string;try{id=rwUuid(v.id);}catch{throw new BoundaryError("RW_DOCUMENT_ACTION_INVALID",422);}
  if(documentView==="order-lifecycle"&&!(["reserve","release","fulfill"] as unknown[]).includes(v.action))throw new BoundaryError("RW_DOCUMENT_ACTION_INVALID",422);
  const result=documentView==="quotation-accept"?await db.rpc("rw_quotation_accept_candidate",{t,b,a:a.userId,p_id:id,p_evidence:v.evidence.trim()}):await db.rpc("rw_order_lifecycle_candidate",{t,b,a:a.userId,p_id:id,p_action:v.action,p_evidence:v.evidence.trim()});
  if(result.error||!result.data||result.data.checkoutEnabled!==false||result.data.quotationId!==id)throw new BoundaryError("RW_DOCUMENT_ACTION_UNCONFIRMED",409);
  return nc(ok(result.data));
 }
 if(documentView==="quotation-create"||documentView==="quotation-convert"){
  let result;
  if(documentView==="quotation-create"){
   let q;try{q=parseRwQuotationCreate(payload);}catch{throw new BoundaryError("RW_QUOTATION_INVALID",422);}
   result=await db.rpc("rw_quotation_create_candidate",{t,b,a:a.userId,p_id:q.id,p_member:q.memberId,p_revision:q.promotionRevision,p_mode:q.priceMode,p_policy:q.policyId,p_policy_revision:q.policyRevision,p_days:q.validDays,p_terms:q.terms,p_lines:q.lines});
  }else{
   let id:string;try{id=parseRwQuotationConvert(payload);}catch{throw new BoundaryError("RW_QUOTATION_INVALID",422);}
   result=await db.rpc("rw_quotation_convert_candidate",{t,b,a:a.userId,p_id:id});
  }
  if(result.error){const code=result.error.message?.split("\n")[0]??"";if(["RW_QUOTATION_CONFLICT","RW_PROMOTION_CONFLICT","RW_QUOTATION_POLICY_CONFLICT","RW_CATALOG_CONFLICT","RW_QUOTATION_EXPIRED","RW_PROMOTION_MEMBER_DENIED","RW_PROMOTION_DISCOUNT_LIMIT","RW_QUOTATION_NOT_FOUND"].includes(code))throw new BoundaryError(code,409);throw new BoundaryError("RW_QUOTATION_UNAVAILABLE",503);}
  if(!result.data||result.data.checkoutEnabled!==false||result.data.stockReserved!==false)throw new BoundaryError("RW_QUOTATION_UNAVAILABLE",503);
  return nc(ok(result.data));
 }
 if(memberSearch){
  let input;try{input=parseRwMemberSearch(payload);}catch{throw new BoundaryError("RW_MEMBER_SEARCH_INVALID",422);}
  const result=await db.rpc("rw_promotion_member_search_candidate",{t,b,a:a.userId,p_kind:input.kind,p_query:input.query});
  if(result.error)throw new BoundaryError("RW_MEMBER_SEARCH_UNAVAILABLE",503);
  return nc(ok({members:parseRwMemberSearchResults(result.data),checkoutEnabled:false}));
 }
 if(promotion){
  let cfg;try{cfg=parseRwPromotionConfig(payload);}catch{throw new BoundaryError("RW_INVALID_PROMOTION_CONFIG",422);}
  const result=await db.rpc("rw_promotion_config_save_candidate",{t,b,a:a.userId,p_revision:cfg.revision,p_groups:cfg.groups,p_members:cfg.members,p_promotions:cfg.promotions});
  if(result.error){const code=result.error.message?.split("\n")[0]??"";if(code==="RW_PROMOTION_CONFLICT")throw new BoundaryError(code);if(["RW_INVALID_PROMOTION_CONFIG","RW_PROMOTION_MEMBER_DENIED","RW_PROMOTION_PRODUCT_DENIED"].includes(code))throw new BoundaryError(code,422);throw new BoundaryError("RW_PROMOTION_SAVE_FAILED",503);}
  const saved=parseRwPromotionConfig(result.data);if(saved.revision!==cfg.revision+1)throw new BoundaryError("RW_PROMOTION_SAVE_FAILED",503);
  return nc(ok({...saved,checkoutEnabled:false}));
 }
 if(payload&&typeof payload==="object"&&Object.hasOwn(payload,"tiers")){
  let cfg;try{cfg=parseRwTierSave(payload);}catch{throw new BoundaryError("RW_INVALID_TIERS",422);}
  const result=await db.rpc("rw_catalog_price_tiers_save_candidate",{p_tenant:t,p_branch:b,p_actor:a.userId,p_product:cfg.productId,p_revision:cfg.revision,p_pack:cfg.pack,p_carton:cfg.carton,p_tiers:cfg.tiers});
  if(result.error){const code=result.error.message?.split("\n")[0]??"";if(code==="RW_PRICE_CONFLICT")throw new BoundaryError(code);if(["RW_INVALID_TIERS","RW_INVALID_SKU"].includes(code))throw new BoundaryError(code,422);if(["RW_FORBIDDEN","FORBIDDEN_PROCUREMENT","RW_THB_REQUIRED"].includes(code))throw new BoundaryError("RW_FORBIDDEN",403);throw new BoundaryError("RW_PRICE_SAVE_FAILED",503);}
  if(!result.data||result.data.id!==cfg.productId||result.data.checkoutEnabled!==false||typeof result.data.revision!=="string")throw new BoundaryError("RW_PRICE_SAVE_FAILED",503);
  return nc(ok(result.data));
 }
 let input;try{input=parseRwPriceConfig(payload);}catch{throw new BoundaryError("RW_INVALID_INPUT",422);}
 const r=await db.from("products").select("id,price,metadata,updated_at").eq("tenant_id",t).eq("branch_id",b).eq("id",input.productId).eq("is_active",true).is("deleted_at",null).maybeSingle();
 if(r.error)throw new BoundaryError("RW_CATALOG_UNAVAILABLE",503);
 if(!r.data)throw new BoundaryError("RW_PRODUCT_NOT_FOUND",404);
 if(r.data.updated_at!==input.revision||r.data.metadata&&typeof r.data.metadata==="object"&&Object.hasOwn(r.data.metadata,RW_TIER_KEY))throw new BoundaryError("RW_PRICE_CONFLICT");
 let metadata;try{metadata=mergeRwPriceConfig(r.data.metadata,r.data.price,input);}catch{throw new BoundaryError("RW_INVALID_WHOLESALE",422);}
 const saved=await db.from("products").update({metadata,updated_at:new Date().toISOString()}).eq("tenant_id",t).eq("branch_id",b).eq("id",input.productId).eq("updated_at",input.revision).eq("is_active",true).is("deleted_at",null).select("id,updated_at").maybeSingle();
 if(saved.error)throw new BoundaryError("RW_PRICE_SAVE_FAILED",503);
 if(!saved.data)throw new BoundaryError("RW_PRICE_CONFLICT");
 return nc(ok({id:saved.data.id,revision:saved.data.updated_at,checkoutEnabled:false}));
 }catch(e){return response(e);}}
