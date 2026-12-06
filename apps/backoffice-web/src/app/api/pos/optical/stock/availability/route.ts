import {fail,ok} from "@/lib/http";
import {PosGuardError,requirePermission,requirePosSession} from "@/lib/pos-session-guard";
import {requireOpticalRetailEntitlement} from "@/lib/server/optical-entitlement";
import {getTenantPosCurrencyCode} from "@/lib/server/custom-pos-currency";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {collectPagedShiftRows} from "@/lib/pos-shift-query-pagination";
import {opticalSellableStock} from "@/lib/optical/optical-checkout-guard";
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// Advisory stock snapshot for the current basket only. Atomic payment remains authoritative.
export async function GET(request:Request){
 try{
  const scope=await requirePosSession();
  requirePermission(scope,"sale:create");
  const tenantId=scope.session.tenant_id,branchId=scope.session.branch_id;
  if(!tenantId||!branchId||!await requireOpticalRetailEntitlement(tenantId)||await getTenantPosCurrencyCode(tenantId)!=="LAK")
   return fail("optical_stock_denied","Optical stock unavailable.",403);
  const requested=new URL(request.url).searchParams.getAll("product_id");
  if(!requested.length||requested.length>100||requested.some(id=>!uuid.test(id)))
   return fail("optical_stock_invalid_products","Invalid Optical basket.",422);
  const ids=[...new Set(requested.map(id=>id.toLowerCase()))];
  const db=getSupabaseServiceClient();
  const [products,bins,recipes]=await Promise.all([
   db.from("products").select("id,is_active,stock_deduction_mode,metadata,price").eq("tenant_id",tenantId).eq("branch_id",branchId).is("deleted_at",null).in("id",ids),
   db.from("optical_stock_bins").select("product_id,currency_code,on_hand,reserved,unit_price,kind").eq("tenant_id",tenantId).eq("branch_id",branchId).in("product_id",ids),
   collectPagedShiftRows<{product_id:string}>((from,to)=>db.from("recipes").select("product_id").eq("tenant_id",tenantId).eq("branch_id",branchId).in("product_id",ids).order("product_id").order("ingredient_id").range(from,to))
  ]);
  if(products.error||bins.error||recipes.error)return fail("optical_stock_catalog_unavailable","Unable to verify Optical stock.",503);
  const stock=opticalSellableStock(bins.data??[],ids);
  const recipeIds=new Set((recipes.data??[]).map(row=>String(row.product_id)));
  const binById=new Map((bins.data??[]).map(bin=>[String(bin.product_id),bin]));
  const allowed=new Set((products.data??[]).filter(row=>{
   const meta=row.metadata as Record<string,unknown>|null;
   const bin=binById.get(String(row.id));
   return row.is_active===true&&row.stock_deduction_mode==="unit_only"&&meta?.business_mode==="optical_retail"&&meta?.currency_code==="LAK"&&
    ["frame","lens","accessory"].includes(String(meta?.optical_kind??""))&&bin?.kind===meta?.optical_kind&&
    typeof row.price==="number"&&Number.isSafeInteger(row.price)&&row.price>=0&&bin?.unit_price===row.price&&!recipeIds.has(String(row.id));
  }).map(row=>String(row.id)));
  const response=ok({tenant_id:tenantId,branch_id:branchId,products:ids.map(id=>({id,stock_on_hand_units:allowed.has(id)?stock.get(id)??0:0}))});
  response.headers.set("Cache-Control","private, no-store");
  return response;
 }catch(error){
  return error instanceof PosGuardError?fail(error.code,error.message,error.status):fail("optical_stock_catalog_unavailable","Unable to verify Optical stock.",503);
 }
}
