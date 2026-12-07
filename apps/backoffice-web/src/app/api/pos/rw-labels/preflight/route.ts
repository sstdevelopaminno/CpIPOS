import {requirePosSession,requirePermission,PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {assertPosMenuPageAllowed} from "@/lib/server/pos-menu-policy-service";
import {getCustomPosStockUiMode} from "@/lib/server/custom-stock-ui-policy";
import {getSupabaseServiceClient} from "@/lib/supabase-admin";
import {parseLabelPreflight} from "@/lib/retail-wholesale/label-preflight";
import {planLabels,type LabelLine} from "@/lib/retail-wholesale/label-print";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
// Read-only candidate: never returns HTML, tokens, spooler names, or queue jobs.
export async function POST(req:Request){
 try{
  if(req.headers.get("origin")!==new URL(req.url).origin||req.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return nc(fail("RW_LABEL_ORIGIN","Same-origin JSON required.",403));
  if(process.env.RW_LABEL_PREFLIGHT_ENABLED!=="true")return nc(fail("RW_LABEL_DISABLED","Label preflight is not enabled.",503));
  const {session,...scope}=await requirePosSession();
  requirePermission({session,...scope},"inventory:view");
  const tenantId=session.tenant_id,branchId=session.branch_id;
  if(!session.device_code||!["owner","manager"].includes(session.role)||await getCustomPosStockUiMode(tenantId)!=="retail_wholesale")return nc(fail("RW_LABEL_FORBIDDEN","Access denied.",403));
  await assertPosMenuPageAllowed(tenantId,"/preview/pos/stock");
  await requirePosApiFeature({tenantId,branchId},"stock_management");
  let c;try{
   const raw=await req.text();if(raw.length>65536)throw Error();c=parseLabelPreflight(JSON.parse(raw));
  }catch{return nc(fail("RW_LABEL_INVALID","Invalid label layout or item selection.",422));}
  if(c.branchId!==branchId)return nc(fail("RW_LABEL_BRANCH_REQUIRED","Switch to the target branch session first.",403));
  const db=getSupabaseServiceClient();
  const lines:LabelLine[]=[];
  const byId=new Map<string,LabelLine["product"]>();
  for(let i=0;i<c.items.length;i+=100){
   const result=await db.from("products").select("id,sku,name,price").eq("tenant_id",tenantId).eq("branch_id",branchId).eq("is_active",true).is("deleted_at",null).in("id",c.items.slice(i,i+100).map(x=>x.productId));
   if(result.error)return nc(fail("RW_LABEL_UNAVAILABLE","Unable to load products.",503));
   for(const p of result.data??[]){const price=Number(p.price);if(!Number.isFinite(price)||price<0||typeof p.name!=="string")return nc(fail("RW_LABEL_INVALID_PRODUCT","Product requires review.",409));byId.set(p.id,{id:p.id,sku:p.sku,name:p.name,price});}
  }
  for(const item of c.items){const product=byId.get(item.productId);if(!product)return nc(fail("RW_LABEL_PRODUCT_UNAVAILABLE","Product not available in this branch.",404));lines.push({product,copies:item.copies});}
  try{const p=planLabels(lines,c.settings);return nc(ok({mode:"preflight_only",queued:false,printer_verified:false,request_id:c.requestId,total_labels:p.total,total_sheets:p.pages,columns:p.cols,rows:p.rows}));}
  catch{return nc(fail("RW_LABEL_INVALID_LAYOUT","Barcode or media does not fit.",422));}
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_LABEL_UNAVAILABLE","Label preflight unavailable.",503));}
}
