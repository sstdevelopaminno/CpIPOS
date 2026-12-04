import {requirePosSession,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {rwSalesPreviewAllowed} from "@/lib/retail-wholesale/sales-preview-policy";
import {parseRwCheckoutRequest} from "@/lib/retail-wholesale/checkout-request";
import {parseRwPromotionQuoteRequest,quoteRwPersistedPromotion} from "@/lib/retail-wholesale/promotion-persistence";
import {fail,ok} from "@/lib/http";
import {createHash} from "node:crypto";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {mapCatalogRule} from "@/lib/retail-wholesale/sales-preview";
import {quoteRwCheckoutReadOnly,type RwQuotePolicy} from "@/lib/retail-wholesale/checkout-quote";
import {rwUuid} from "@/lib/retail-wholesale/canonical-boundary";
export const dynamic="force-dynamic";
function denied(code:string,status:number){const r=fail(code,code,status);r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
// Dormant endpoint. No RPC, database client, payment, order, or fallback.
// The production denial is deliberately independent of any environment flag.
export async function POST(req:Request){
 if(!previewEnv())return denied("RW_CHECKOUT_NOT_RELEASED",503);
 if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return denied("ORIGIN_FORBIDDEN",403);
 try{
 const {s,db}=await previewScope();
 const size=Number(req.headers.get("content-length")??0);if(!Number.isFinite(size)||size<0||size>65536)return denied("RW_INVALID_INPUT",422);
 // Bound the actual stream even when Content-Length is absent/untrusted.
 const reader=req.body?.getReader();if(!reader)return denied("RW_INVALID_INPUT",422);
 const decoder=new TextDecoder("utf-8",{fatal:true});let total=0,raw="";let input:ReturnType<typeof parseRwCheckoutRequest>;
 const view=new URL(req.url).searchParams.get("view");let promotion:ReturnType<typeof parseRwPromotionQuoteRequest>|null=null;
 try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>65536){await reader.cancel();return denied("RW_INVALID_INPUT",422);}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();const body:unknown=JSON.parse(raw);if(view==="promotion-quote"){promotion=parseRwPromotionQuoteRequest(body);input=promotion.checkout;}else input=parseRwCheckoutRequest(body);}catch{return denied("RW_INVALID_INPUT",422);}finally{reader.releaseLock();}
 if(view==="quote"||view==="promotion-quote"){
  // Only the explicitly isolated fixture policy is supported here. Never
  // derive VAT from the browser or substitute a default when absent.
  const policies=await db.from("rw_canonical_test_fiscal_policy").select("id,tenant_id,branch_id,revision,vat_mode,rate_bps,max_discount_bps").eq("tenant_id",s.tenant_id).or("branch_id.eq."+s.branch_id+",branch_id.is.null").limit(3);
  if(policies.error||!policies.data)return denied("RW_FISCAL_POLICY_UNAVAILABLE",503);
  const rows=policies.data,branch=rows.filter(p=>p.branch_id===s.branch_id),base=rows.filter(p=>p.branch_id===null);
  if(rows.length>2||branch.length>1||base.length>1||branch.length+base.length!==rows.length)return denied("RW_FISCAL_POLICY_UNAVAILABLE",503);
  const p=branch[0]??base[0];
  if(!p||!["disabled","inclusive","exclusive"].includes(p.vat_mode))return denied("RW_FISCAL_POLICY_UNAVAILABLE",503);
  const catalog=await db.from("products").select("id,sku,name,price,metadata,updated_at").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("is_active",true).is("deleted_at",null).in("id",input.lines.map(l=>l.product_id));
  if(catalog.error)return denied("RW_CATALOG_UNAVAILABLE",503);
  const rules=(catalog.data??[]).flatMap(row=>{const rule=mapCatalogRule(row);return rule&&typeof row.updated_at==="string"?[{...rule,revision:row.updated_at}]:[];});
  try{
   const policy:RwQuotePolicy={id:p.id,tenantId:p.tenant_id,branchId:p.branch_id,revision:p.revision,vat:{mode:p.vat_mode,rateBps:p.rate_bps},maxDiscountBps:p.max_discount_bps};
   if(promotion){
    const ctx=await db.rpc("rw_promotion_quote_context_candidate",{t:s.tenant_id,b:s.branch_id,a:s.user_id,p_member:promotion.memberId,p_revision:promotion.promotionRevision});
    if(ctx.error||!ctx.data)return denied("RW_PROMOTION_CONTEXT_DENIED",409);
    return nc(ok(quoteRwPersistedPromotion(promotion,{tenantId:s.tenant_id,branchId:s.branch_id},rules,policy,ctx.data)));
   }
   return nc(ok(quoteRwCheckoutReadOnly(input,{tenantId:s.tenant_id,branchId:s.branch_id},rules,policy)));
  }catch{return denied("RW_QUOTE_CONFLICT",409);}
 }
 // Shape validation is not an authoritative quote or write authorization.
 return denied("RW_CHECKOUT_NOT_RELEASED",503);
 }catch(e){if(e instanceof PosGuardError)return denied("RW_SCOPE_DENIED",e.status);if(e instanceof RwBoundaryError)return denied(e.code,e.status);return denied("RW_BOUNDARY_UNAVAILABLE",503);}
}

class RwBoundaryError extends Error{constructor(public code:string,public status:number){super(code);}}
function nc(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
function previewEnv(){
 const env={VERCEL_ENV:process.env.VERCEL_ENV,RW_SALES_UI_UAT_ENABLED:process.env.RW_SALES_UI_UAT_ENABLED,RW_WAREHOUSE_UAT_ENABLED:process.env.RW_WAREHOUSE_UAT_ENABLED,RW_WAREHOUSE_UAT_TENANT_ID:process.env.RW_WAREHOUSE_UAT_TENANT_ID,RW_WAREHOUSE_UAT_TENANT_IDS:process.env.RW_WAREHOUSE_UAT_TENANT_IDS,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_WAREHOUSE_UAT_PROJECT_REF:process.env.RW_WAREHOUSE_UAT_PROJECT_REF};
 // Reject live/misconfigured data planes before any auth helper can touch them.
 const probeTenant=(env.RW_WAREHOUSE_UAT_TENANT_IDS??env.RW_WAREHOUSE_UAT_TENANT_ID??"").split(",")[0].trim();
 return rwSalesPreviewAllowed(probeTenant,env)?env:null;

}
async function previewScope(){
 const env=previewEnv();if(!env)throw new RwBoundaryError("RW_CHECKOUT_NOT_RELEASED",503);
 const scope=await requirePosSession();requirePermission(scope,"sale:create");requirePermission(scope,"inventory:view");
 const s=scope.session;
 if(!s.tenant_id||!s.branch_id||!s.user_id||!s.device_id||!s.device_code||!s.shift_id||(s.role!=="owner"&&s.role!=="manager")||!rwSalesPreviewAllowed(s.tenant_id,env))throw new RwBoundaryError("RW_SCOPE_DENIED",403);
 const db=getPrimarySupabaseServiceClient();
 // Do not rely on a cached session alone for this read-only boundary.
 const fresh=await db.from("pos_sessions").select("id,tenant_id,branch_id,user_id,device_id,device_code,shift_id,role,status,revoked_at,expires_at").eq("id",s.id).eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("user_id",s.user_id).maybeSingle();
 const v=fresh.data;
 if(fresh.error||!v||v.device_id!==s.device_id||v.device_code!==s.device_code||v.shift_id!==s.shift_id||v.role!==s.role||v.status!=="active"||v.revoked_at!==null||!Number.isFinite(Date.parse(v.expires_at))||Date.parse(v.expires_at)<=Date.now())throw new RwBoundaryError("RW_SCOPE_DENIED",403);
 const access=await db.rpc("rw_require_live_actor_v1",{p_tenant:s.tenant_id,p_branch:s.branch_id,p_actor:s.user_id,p_owner:false});
 if(access.error||await getCustomPosStockUiMode(s.tenant_id)!=="retail_wholesale")throw new RwBoundaryError("RW_SCOPE_DENIED",403);
 const scopeKey=createHash("sha256").update(JSON.stringify(["rw-probe-v1",s.tenant_id,s.branch_id,s.user_id,s.device_id,s.id,s.shift_id])).digest("hex");
 return {s,db,scopeKey};
}
// No real checkout status or completion is asserted. Missing data is unknown.
export async function GET(req:Request){
 if(!previewEnv())return denied("RW_CHECKOUT_NOT_RELEASED",503);
 if(req.headers.get("sec-fetch-site")==="cross-site")return denied("ORIGIN_FORBIDDEN",403);
 try{
  const {s,db,scopeKey}=await previewScope();const url=new URL(req.url);
  if(url.searchParams.get("view")==="context")return nc(ok({scopeKey,checkoutEnabled:false,synthetic:true}));
  if(url.searchParams.get("view")!=="status")return denied("RW_INVALID_VIEW",422);
  let id:string;try{id=rwUuid(url.searchParams.get("requestId"));}catch{return denied("RW_INVALID_INPUT",422);}
  const row=await db.from("rw_checkout_quotes").select("request_id").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("actor_id",s.user_id).eq("session_id",s.id).eq("device_id",s.device_id).eq("shift_id",s.shift_id).eq("request_id",id).maybeSingle();
  return nc(ok({requestId:id,scopeKey,status:!row.error&&row.data?"record_observed_review_required":"unknown",checkoutEnabled:false,synthetic:true}));
 }catch(e){if(e instanceof PosGuardError)return denied("RW_SCOPE_DENIED",e.status);if(e instanceof RwBoundaryError)return denied(e.code,e.status);return denied("RW_BOUNDARY_UNAVAILABLE",503);}
}
