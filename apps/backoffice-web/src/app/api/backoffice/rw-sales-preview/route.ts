import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwSalesPreviewAllowed} from "@/lib/retail-wholesale/sales-preview-policy";
import {mapCatalogRule} from "@/lib/retail-wholesale/sales-preview";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
function nc(r:Response){r.headers.set("Cache-Control","private, no-store, max-age=0");return r;}
// GET only. No checkout, inventory, CRM or payment write is exposed.
export async function GET(){try{
 const a=await getPosApiAuthContext({requiredPermissions:["sale:create","inventory:view"]});
 if(!a.tenantId||!a.branchId||!rwSalesPreviewAllowed(a.tenantId,{RW_SALES_UI_UAT_ENABLED:process.env.RW_SALES_UI_UAT_ENABLED,VERCEL_ENV:process.env.VERCEL_ENV,RW_WAREHOUSE_UAT_ENABLED:process.env.RW_WAREHOUSE_UAT_ENABLED,RW_WAREHOUSE_UAT_TENANT_ID:process.env.RW_WAREHOUSE_UAT_TENANT_ID,RW_WAREHOUSE_UAT_TENANT_IDS:process.env.RW_WAREHOUSE_UAT_TENANT_IDS,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_WAREHOUSE_UAT_PROJECT_REF:process.env.RW_WAREHOUSE_UAT_PROJECT_REF}))return nc(fail("RW_SALES_PREVIEW_DISABLED","Preview only.",503));
 if((a.branchRole!=="owner"&&a.branchRole!=="manager")||await getCustomPosStockUiMode(a.tenantId)!=="retail_wholesale")return nc(fail("RW_FORBIDDEN","CUSTOM RW owner/manager required.",403));
 await requirePosApiFeature(a,"stock_management");
 const db=getPrimarySupabaseServiceClient();
 const access=await db.rpc("rw_require_procurement_actor_candidate",{p_tenant:a.tenantId,p_branch:a.branchId,p_actor:a.userId,p_owner:false});
 if(access.error)return nc(fail("RW_SCOPE_UNAVAILABLE","RW scope not verified.",403));
 const r=await db.from("products").select("id,sku,name,price,metadata",{count:"exact"}).eq("tenant_id",a.tenantId).eq("branch_id",a.branchId).eq("is_active",true).is("deleted_at",null).order("sku").order("id").limit(501);
 if(r.error)return nc(fail("RW_CATALOG_UNAVAILABLE","Catalogue unavailable.",503));
 if((r.count??0)>500)return nc(fail("RW_CATALOG_LIMIT","Catalogue exceeds preview limit.",422));
 const rules=(r.data??[]).map(mapCatalogRule).filter(x=>x!==null);
 return nc(ok({rules,excluded:(r.data??[]).length-rules.length,readOnly:true,checkoutEnabled:false}));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"POS access denied.",e.status));const f=featureGateFail(e);return nc(f??fail("RW_CATALOG_UNAVAILABLE","Catalogue unavailable.",503));}}
