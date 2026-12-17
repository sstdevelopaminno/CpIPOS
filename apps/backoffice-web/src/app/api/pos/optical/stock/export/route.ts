import {NextResponse} from "next/server";
import {requirePosSession,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
import {requireTenantFeature,FeatureGateError} from "@/lib/feature-gate";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {requireOpticalRetailEntitlement} from "@/lib/server/optical-entitlement";
import {getOpticalBranchScope,getOpticalManageBranchScope,verifyOpticalBranch} from "@/lib/server/optical-stock-branch-scope";
import {getTenantPosCurrencyCode} from "@/lib/server/custom-pos-currency";
import {collectShiftRowsForIds} from "@/lib/pos-shift-query-pagination";
import {buildOpticalXlsx,type Cell} from "@/lib/optical/optical-xlsx-builder";

export const dynamic="force-dynamic";
const MAX_ROWS=10000,PAGE=500;
type Product={id:string;sku:string|null;name:string;category:string|null;price:number;is_active:boolean;sell_unit:string|null;metadata:Record<string,unknown>|null};
type Bin={product_id:string;brand:string|null;model:string|null;color:string|null;frame_size:string|null;lens_index:string|null;lens_sph:number|null;lens_cyl:number|null;on_hand:number;reserved:number;unit_price:number;currency_code:string};
const isOptical=(p:Product)=>p.metadata?.business_mode==="optical_retail"||["frame","lens","accessory"].includes(String(p.metadata?.optical_kind))||/^(กรอบแว่น|เลนส์|แว่นตา|optical|frames?|lenses?|imdc optical qa)(\s|$)/i.test(String(p.category??"").trim());
const str=(v:unknown):Cell=>v==null?null:String(v);
const power=(v:unknown):Cell=>v==null||v===""||!Number.isFinite(Number(v))?null:(Number(v)>0?"+":"")+Number(v).toFixed(2);
const fail=(message:string,status:number)=>new NextResponse(message,{status,headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"}});
export async function GET(request:Request){
 try{
  const scope=await requirePosSession();
  requirePermission(scope,"inventory:view");
  const tenant=scope.session.tenant_id,params=new URL(request.url).searchParams;
  const branches=await getOpticalBranchScope(scope);
  const branch=verifyOpticalBranch(params.get("branch_id")||scope.session.branch_id,await getOpticalManageBranchScope(scope,branches));
  await requireTenantFeature(tenant,"stock_management",branch);
  const mode=await getCustomPosStockUiMode(tenant);
  if(!["optical","mixed"].includes(mode)||!await requireOpticalRetailEntitlement(tenant))return fail("Optical export is not authorized",403);
  const currency=await getTenantPosCurrencyCode(tenant),db=getSupabaseServiceClient();
  const products:Product[]=[];
  for(let offset=0;offset<=MAX_ROWS;offset+=PAGE){
   let query=db.from("products").select("id,sku,name,category,price,is_active,sell_unit,metadata").eq("tenant_id",tenant).eq("branch_id",branch).is("deleted_at",null);
   if(params.get("show_inactive")!=="1")query=query.eq("is_active",true);
   const {data,error}=await query.order("id",{ascending:true}).range(offset,offset+PAGE-1);
   if(error)return fail("Unable to load stock. Please retry.",503);
   const batch=(data??[]) as Product[];
   products.push(...batch);
   if(products.length>MAX_ROWS)return fail("Export exceeds 10,000 catalog rows. Contact IT for a larger report.",413);
   if(batch.length<PAGE)break;
  }
  const rows=products.filter(isOptical);
  const bins=await collectShiftRowsForIds<Bin>(rows.map(p=>p.id),(ids,from,to)=>db.from("optical_stock_bins").select("product_id,brand,model,color,frame_size,lens_index,lens_sph,lens_cyl,on_hand,reserved,unit_price,currency_code").eq("tenant_id",tenant).eq("branch_id",branch).in("product_id",ids).order("product_id",{ascending:true}).range(from,to));
  if(bins.error)return fail("Unable to verify stock. Please retry.",503);
  const map=new Map((bins.data??[]).filter(b=>b.currency_code===currency).map(b=>[b.product_id,b]));
  const cells:Cell[][]=[["SKU","Name","Category","Brand","Model","Color","Size","Index","SPH","CYL","ADD","Unit","On hand","Reserved","Available","Price","Currency","Active","Stock verification"]];
  for(const p of rows){
   const b=map.get(p.id),m=p.metadata??{};
   cells.push([p.sku,p.name,str(m.optical_kind??p.category),str(b?.brand??m.optical_brand),str(b?.model??m.optical_model),str(b?.color??m.optical_color),str(b?.frame_size??m.optical_frame_size),str(b?.lens_index??m.optical_lens_index),power(b?.lens_sph??m.optical_lens_sph),power(b?.lens_cyl??m.optical_lens_cyl),power(m.optical_lens_add),p.sell_unit,b?.on_hand??null,b?.reserved??null,b?Math.max(0,b.on_hand-b.reserved):null,b?.unit_price??p.price,currency,p.is_active?"yes":"no",b?"verified":"unverified"]);
  }
  const bytes=buildOpticalXlsx(cells);
  return new NextResponse(bytes,{headers:{"Content-Type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","Content-Disposition":'attachment; filename="optical-stock.xlsx"',"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 }catch(error){
  if(error instanceof PosGuardError||error instanceof FeatureGateError)return fail(error.message,error.status);
  console.error("[optical-stock-export]",error);
  return fail("Unable to export stock. Please retry.",503);
 }
}
