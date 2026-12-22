import {catalogTargetAllowed} from "@/lib/retail-wholesale/catalog-branch-scope";
import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {parseRwCatalogCommand} from "@/lib/retail-wholesale/catalog-command";
import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
import {ok,fail} from "@/lib/http";
import {getProductSpecialPrice,isProductRecommended} from "@/lib/pos/product-metadata";
import {explicitRetailPrice} from "@/lib/retail-wholesale/stock-display";
import {isSkuConflictCandidate,classifySkuConflict,exactSkuLikePattern} from "@/lib/retail-wholesale/catalog-sku-conflict";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_ORIGIN_FORBIDDEN","Same-origin JSON required.",403));
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!a.tenantId||!a.branchId||!a.userId||!["owner","manager"].includes(a.branchRole??"")||await getCustomPosStockUiMode(a.tenantId,{strictWrite:true})!=="retail_wholesale")return nc(fail("RW_FORBIDDEN","CUSTOM RW owner or manager required.",403));
  await requirePosApiFeature(a,"stock_management");
  if(process.env.RW_CATALOG_ENABLED!=="true")return nc(fail("RW_CATALOG_NOT_ENABLED","RW catalog is not yet enabled.",503));
  let c;try{const raw=await req.text();if(raw.length>8192)throw Error();c=parseRwCatalogCommand(JSON.parse(raw),()=>String(crypto.getRandomValues(new Uint8Array(6)).reduce((n,b)=>n*256+b,0)%100000000000000).padStart(14,"0"));}catch{return nc(fail("RW_INVALID_CATALOG","Invalid product details.",422));}
  if(!await catalogTargetAllowed(a,c.branchId))return nc(fail("RW_BRANCH_SESSION_REQUIRED","Switch to the target branch session first.",403));
  if(c.sellUnit&&process.env.RW_PRODUCT_UNITS_ENABLED!=="true")return nc(fail("RW_UNIT_UNAVAILABLE","Product units are not enabled.",503));
  if(c.referenceCost!==undefined&&(process.env.RW_REFERENCE_COST_ENABLED!=="true"||!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED})))return nc(fail("RW_COST_UNAVAILABLE","Reference cost unavailable.",503));
  const db=getPrimarySupabaseServiceClient();
  const started=Date.now();
  const r=await db.rpc(c.referenceCost!==undefined?"rw_catalog_save_with_reference_cost_v1":c.skuEdit?"rw_catalog_edit_barcode_v1":c.sellUnit?"rw_catalog_save_with_unit_v1":"rw_catalog_save_v1",{p_tenant:a.tenantId,p_branch:c.branchId,p_actor:a.userId,p_product:c.productId,p_expected_updated_at:c.expectedUpdatedAt,p_sku:c.sku,p_name:c.name,p_category:c.category,p_store_price:c.storePrice,p_online_price:c.onlinePrice,p_special_price:c.specialPrice,p_wholesale_price:c.wholesalePrice,p_recommended:c.recommended,...(c.sellUnit?{p_unit:c.sellUnit}:{}),...(c.referenceCost!==undefined?{p_reference_cost:c.referenceCost,p_sku_edit:c.skuEdit===true}:{})});
  const rpcMs=Date.now()-started;
  if(r.error){const code=r.error.message?.split("\n")[0]??"";
   if(["RW_FORBIDDEN","FORBIDDEN_PROCUREMENT","RW_THB_REQUIRED"].includes(code))return nc(fail("RW_FORBIDDEN","Access denied.",403));
   if(code==="RW_CATALOG_NOT_ENABLED")return nc(fail(code,"Branch catalog is not enabled.",503));
   if(code==="RW_INVALID_CATALOG"||code==="RW_UNIT_UNKNOWN")return nc(fail(code,"Invalid product details.",422));
   if(isSkuConflictCandidate(r.error)){
    // Verify only after the transactional write rejected the request. The original
    // write is not retried or bypassed. Include archived rows, as the DB guard does.
    let lookup=db.from("products").select("id,sku,name,is_active,deleted_at,category,price,sell_unit,updated_at,metadata").eq("tenant_id",a.tenantId).eq("branch_id",c.branchId).ilike("sku",exactSkuLikePattern(c.sku));
    if(c.productId)lookup=lookup.neq("id",c.productId);
    const evidence=await lookup.limit(3);
    const conflict=classifySkuConflict(c.sku,c.productId,evidence.data??[],!!evidence.error);
    // Return an editable snapshot only for a verified, active conflict in the
    // authorized branch. The normal edit RPC still checks identity and revision.
    const matched=conflict.existingProduct?.active?(evidence.data??[]).find(row=>row.id!==c.productId&&row.is_active&&!row.deleted_at&&row.sku===conflict.existingProduct?.sku):null;
    const editProduct=matched?{id:matched.id,sku:matched.sku,name:matched.name,category:matched.category,price:Number(matched.price),sell_unit:matched.sell_unit,updated_at:matched.updated_at,special_price:getProductSpecialPrice(matched.metadata),is_recommended:isProductRecommended(matched.metadata),rw_online_price:explicitRetailPrice(matched.metadata?.rw_online_price),rw_wholesale_price:explicitRetailPrice(matched.metadata?.rw_wholesale_price),rw_reference_cost:explicitRetailPrice(matched.metadata?.rw_reference_unit_cost)}:null;
    return nc(Response.json({data:null,error:{...conflict,editProduct,message:conflict.code==="RW_DUPLICATE_SKU"?"SKU already exists in this branch.":"SKU conflict not confirmed; product was not saved."}},{status:conflict.code==="RW_CATALOG_UNAVAILABLE"?503:409}));
   }
   if(code==="RW_DUPLICATE_NAME")return nc(Response.json({data:null,error:{code,message:"Product name already exists in this branch.",submittedSku:c.sku}},{status:409}));
   if(code==="RW_CATALOG_CONFLICT"&&c.productId){
    const latest=await db.from("products").select("id,sku,name,category,price,sell_unit,updated_at,metadata").eq("tenant_id",a.tenantId).eq("branch_id",c.branchId).eq("id",c.productId).eq("is_active",true).is("deleted_at",null).maybeSingle();
    const row=latest.data;
    const editProduct=!latest.error&&row?{id:row.id,sku:row.sku,name:row.name,category:row.category,price:Number(row.price),sell_unit:row.sell_unit,updated_at:row.updated_at,special_price:getProductSpecialPrice(row.metadata),is_recommended:isProductRecommended(row.metadata),rw_online_price:explicitRetailPrice(row.metadata?.rw_online_price),rw_wholesale_price:explicitRetailPrice(row.metadata?.rw_wholesale_price),rw_reference_cost:explicitRetailPrice(row.metadata?.rw_reference_unit_cost)}:null;
    return nc(Response.json({data:null,error:{code,message:"Product changed; reload saved values before editing.",editProduct}},{status:409}));
   }
   if(["RW_CATALOG_CONFLICT","RW_MAPPING_REVIEW","RW_BARCODE_HISTORY_REVIEW","RW_OPENING_COST_PENDING"].includes(code))return nc(fail(code,"Reload or review the product before saving.",409));
   return nc(fail("RW_CATALOG_UNAVAILABLE","Product save unavailable.",503));
  }
  const response=nc(ok(r.data));response.headers.set("x-rw-catalog-rpc-ms",String(rpcMs));return response;
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_CATALOG_UNAVAILABLE","Product save unavailable.",503));}
}
