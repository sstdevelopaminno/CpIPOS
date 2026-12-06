import {getPosApiAuthContext} from "@/lib/pos-api-auth";
import {requirePosApiFeature,featureGateFail} from "@/lib/pos-api-feature-guard";
import {PosGuardError} from "@/lib/pos-session-guard";
import {getPrimarySupabaseServiceClient} from "@/lib/supabase-admin";
import {rwLiveReadinessAllowed} from "@/lib/retail-wholesale/live-readiness-policy";
import {ok,fail} from "@/lib/http";
export const dynamic="force-dynamic";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const nc=(r:Response)=>{r.headers.set("Cache-Control","private,no-store,max-age=0");return r;};
const unavailable=()=>nc(fail("RW_RECEIPT_HISTORY_UNAVAILABLE","Receipt history not verified.",503));
const equalInteger=(value:unknown,expected:unknown)=>Number.isSafeInteger(value)&&Number.isSafeInteger(expected)&&value===expected;
export async function GET(req:Request){
 try{
  const a=await getPosApiAuthContext({requiredPermissions:["inventory:view"]});
  if(!a.tenantId||!a.branchId||!a.userId||!["owner","manager"].includes(a.branchRole??""))return nc(fail("RW_FORBIDDEN","Access denied.",403));
  await requirePosApiFeature(a,"stock_management");
  if(!rwLiveReadinessAllowed({VERCEL_ENV:process.env.VERCEL_ENV,NEXT_PUBLIC_SUPABASE_URL:process.env.NEXT_PUBLIC_SUPABASE_URL,RW_LIVE_READINESS_ENABLED:process.env.RW_LIVE_READINESS_ENABLED})||process.env.RW_LIVE_MASTER_PURCHASING_ENABLED!=="true")return unavailable();
  const q=new URL(req.url).searchParams,id=q.get("orderId")??"",p=q.get("page")??"0";
  if([...q.keys()].some(k=>k!=="orderId"&&k!=="page")||q.getAll("orderId").length!==1||q.getAll("page").length>1||!uuid.test(id)||!/^\d{1,4}$/.test(p))return nc(fail("RW_INVALID_SCOPE","Invalid receipt history filter.",422));
  const db=getPrimarySupabaseServiceClient(),t=a.tenantId,b=a.branchId;
  const access=await db.rpc("rw_require_live_actor_v1",{p_tenant:t,p_branch:b,p_actor:a.userId,p_owner:false});
  if(access.error)return nc(fail("RW_FORBIDDEN","Access denied.",403));
  const gate=await db.from("rw_live_branch_release").select("stage,purchasing_enabled").eq("tenant_id",t).eq("branch_id",b).maybeSingle();
  if(gate.error)return unavailable();
  if(gate.data?.stage!=="readiness"||gate.data.purchasing_enabled!==true)return nc(fail("RW_FORBIDDEN","Access denied.",403));
  const order=await db.from("rw_purchase_orders").select("id,order_no,supplier_name,warehouse_id").eq("tenant_id",t).eq("branch_id",b).eq("id",id).maybeSingle();
  if(order.error)return unavailable();
  if(!order.data)return nc(fail("RW_RECEIPT_ORDER_NOT_FOUND","Order not found.",404));
  const lines=await db.from("rw_purchase_order_lines").select("id,sku").eq("tenant_id",t).eq("order_id",id).limit(101);
  if(lines.error||!lines.data||lines.data.length>100)return unavailable();
  const page=Number(p),offset=page*20;
  const lineMap=new Map(lines.data.map(l=>[String(l.id),String(l.sku)]));
  const base={orderId:id,orderNo:String(order.data.order_no),supplierName:String(order.data.supplier_name),warehouseId:String(order.data.warehouse_id),branchId:b,page};
  if(!lineMap.size)return nc(ok({...base,rows:[],hasNext:false}));
  const events=await db.from("rw_purchase_receipt_events").select("request_id,purchase_line_id,actor_id,quantity,cost_minor,response,created_at",{count:"exact"}).eq("tenant_id",t).in("purchase_line_id",[...lineMap.keys()]).order("created_at",{ascending:false}).order("request_id").range(offset,offset+19);
  if(events.error||events.count===null)return unavailable();
  const entries=events.data??[];
  const commands=entries.length?await db.from("rw_warehouse_commands").select("request_id,actor_id,payload,result").eq("tenant_id",t).in("request_id",entries.map(e=>e.request_id)):{data:[],error:null};
  if(commands.error)return unavailable();
  const cmd=new Map((commands.data??[]).map(c=>[String(c.request_id),c]));
  const rows=[];
  for(const e of entries){
   const c=cmd.get(String(e.request_id)),payload=c?.payload,result=c?.result,sku=lineMap.get(String(e.purchase_line_id));
   // Show only event/command pairs that prove a posted receipt for this exact PO/branch.
   if(!c||!payload||!result||!sku||String(c.actor_id)!==String(e.actor_id)||payload.operation!=="rw_live_goods_receipt"||payload.branch_id!==b||payload.order_id!==id||payload.purchase_line_id!==e.purchase_line_id||!equalInteger(payload.quantity,e.quantity)||!equalInteger(result.receipt_cost_minor,e.cost_minor)||result.purchase_line_id!==e.purchase_line_id||!equalInteger(e.response?.receipt_cost_minor,e.cost_minor)||!equalInteger(e.response?.received_quantity,result.received_quantity)||result.gl_posted!==false||typeof payload.evidence_ref!=="string"||!Number.isSafeInteger(e.quantity)||e.quantity<=0||!Number.isSafeInteger(e.cost_minor)||e.cost_minor<0)return unavailable();
   rows.push({requestId:String(e.request_id),lineId:String(e.purchase_line_id),actorId:String(e.actor_id),sku,quantity:e.quantity,costMinor:e.cost_minor,evidenceRef:payload.evidence_ref,createdAt:String(e.created_at)});
  }
  return nc(ok({...base,rows,hasNext:events.count>offset+20}));
 }catch(e){if(e instanceof PosGuardError)return nc(fail(e.code,"Access denied.",e.status));return nc(featureGateFail(e)??fail("RW_RECEIPT_HISTORY_UNAVAILABLE","Receipt history unavailable.",503));}
}
