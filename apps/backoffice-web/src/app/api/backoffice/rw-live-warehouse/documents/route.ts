import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {PosGuardError} from "@/lib/pos-session-guard";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const nc=(r:Response)=>{r.headers.set("Cache-Control","private, no-store, max-age=0");return r;};
const deny=()=>nc(fail("RW_FORBIDDEN","Access denied.",403));
const unavailable=()=>nc(fail("RW_DOCUMENT_HISTORY_UNAVAILABLE","Document history unavailable.",503));
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function GET(req:Request){
 try{
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!a.tenantId||!a.branchId||!a.userId||!["owner","manager"].includes(a.branchRole??""))return deny();
  await requirePosApiFeature(a,"stock_management");
  if(!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED}))return unavailable();
  const q=new URL(req.url).searchParams,kind=q.get("kind"),pageText=q.get("page")??"0",reference=(q.get("reference")??"").trim();
  if([...q.keys()].some(k=>!["kind","page","reference"].includes(k))||q.getAll("kind").length!==1||q.getAll("page").length>1||q.getAll("reference").length>1||!["po","transfer"].includes(kind??"")||!/^\d{1,4}$/.test(pageText)||reference.length>90||(kind==="transfer"&&reference&&!uuid.test(reference)))return nc(fail("RW_INVALID_SCOPE","Invalid document filter.",422));
  const db=getPrimarySupabaseServiceClient(),t=a.tenantId,b=a.branchId,page=Number(pageText),offset=page*10;
  const access=await db.rpc("rw_require_live_actor_v1",{p_tenant:t,p_branch:b,p_actor:a.userId,p_owner:false});
  if(access.error)return deny();
  const gate=await db.from("rw_live_branch_release").select("stage,purchasing_enabled,transfer_draft_enabled").eq("tenant_id",t).eq("branch_id",b).maybeSingle();
  if(gate.error)return unavailable();
  if(gate.data?.stage!=="readiness")return deny();
  if(kind==="po"){
   if(process.env.RW_LIVE_MASTER_PURCHASING_ENABLED!=="true"||gate.data.purchasing_enabled!==true)return deny();
   let query=db.from("rw_purchase_orders").select("id,order_no,supplier_name,warehouse_id,status,net_minor,created_at",{count:"exact"}).eq("tenant_id",t).eq("branch_id",b);
   if(reference)query=query.eq("order_no",reference);
   const result=await query.order("created_at",{ascending:false}).order("id").range(offset,offset+9);
   if(result.error||result.count===null)return unavailable();
   const records=result.data??[],ids=records.map(r=>String(r.id));
   const lines=ids.length?await db.from("rw_purchase_order_lines").select("id,order_id,line_no,sku,quantity,net_minor",{count:"exact"}).eq("tenant_id",t).in("order_id",ids).order("line_no").limit(1000):{data:[],error:null,count:0};
   if(lines.error||!lines.data||lines.count!==lines.data.length)return unavailable();
   const lineRows=lines.data;
   const rows=records.map(r=>({id:r.id,reference:r.order_no,counterparty:r.supplier_name,warehouseId:r.warehouse_id,status:r.status,createdAt:r.created_at,netMinor:r.net_minor,lines:lineRows.filter(l=>l.order_id===r.id).map(l=>({sku:l.sku,quantity:l.quantity,netMinor:l.net_minor}))}));
   if(rows.some(r=>!r.lines.length||r.lines.length>100||!Number.isSafeInteger(r.netMinor)||r.netMinor<0||r.lines.some(l=>!Number.isSafeInteger(l.quantity)||l.quantity<=0||!Number.isSafeInteger(l.netMinor)||l.netMinor<0)||r.lines.reduce((sum,l)=>sum+l.netMinor,0)!==r.netMinor))return unavailable();
   return nc(ok({kind,branchId:b,page,hasNext:result.count>offset+10,rows}));
  }
  if(process.env.RW_LIVE_TRANSFER_DRAFT_ENABLED!=="true"||gate.data.transfer_draft_enabled!==true)return deny();
  let query=db.from("rw_warehouse_transfers").select("id,warehouse_id,status,created_at",{count:"exact"}).eq("tenant_id",t).eq("destination_branch_id",b);
  if(reference)query=query.eq("id",reference);
  const result=await query.order("created_at",{ascending:false}).order("id").range(offset,offset+9);
  if(result.error||result.count===null)return unavailable();
  const records=result.data??[],ids=records.map(r=>String(r.id));
  const lines=ids.length?await db.from("rw_warehouse_transfer_lines").select("transfer_id,sku,quantity,received",{count:"exact"}).eq("tenant_id",t).in("transfer_id",ids).order("sku").limit(1000):{data:[],error:null,count:0};
  if(lines.error||!lines.data||lines.count!==lines.data.length)return unavailable();
  const lineRows=lines.data;
  const rows=records.map(r=>({id:r.id,reference:r.id,warehouseId:r.warehouse_id,status:r.status,createdAt:r.created_at,lines:lineRows.filter(l=>l.transfer_id===r.id).map(l=>({sku:l.sku,quantity:l.quantity,received:l.received}))}));
  if(rows.some(r=>!r.lines.length||r.lines.length>100||r.lines.some(l=>!Number.isSafeInteger(l.quantity)||l.quantity<=0||!Number.isSafeInteger(l.received)||l.received<0||l.received>l.quantity)))return unavailable();
  return nc(ok({kind,branchId:b,page,hasNext:result.count>offset+10,rows}));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_DOCUMENT_HISTORY_UNAVAILABLE","History unavailable.",503));}
}
