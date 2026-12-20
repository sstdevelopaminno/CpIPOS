import "server-only";
import { createHash } from "node:crypto";
import type { AuthContext } from "@/lib/auth-context";
import type { PosSessionRow } from "@/lib/pos-session-guard";
import { isPos118DirectScope, isPos118FoodPrintRoute } from "./direct-food-scope";
import { loadPos118DirectFoodPolicy } from "./direct-food-policy";
import { enqueuePrintJob } from "@/lib/printing/print-service";
import { resolvePrinterRoutes } from "@/lib/printing/printer-routing-service";
import { loadReceiptStoreProfile } from "@/lib/services/store-profile-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { renderKitchenTicketHtml } from "./direct-food-template";
function asRecord(value:unknown):Record<string,unknown>{return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};}
/** Private POS-118 direct food slip, routed only to the already qualified 49:AE
 * receipt assignment. No kitchen ticket, no payment, no fallback, no drawer. */
export async function resolvePos118DirectFoodRoute(auth: AuthContext, session: PosSessionRow) {
  if (!isPos118DirectScope(session) || auth.tenantId !== session.tenant_id || auth.branchId !== session.branch_id) return null;
  const routes = await resolvePrinterRoutes({auth, purpose:"receipt", runtimeDeviceCode:session.device_code, legacyRole:"receipt"});
  if (routes.length !== 1 || !isPos118FoodPrintRoute(routes[0])) return null;
  const route=routes[0];
  return route;
}

export async function queuePos118DirectFoodOrder(args: { auth: AuthContext; session: PosSessionRow; orderId: string }) {
  if (!await loadPos118DirectFoodPolicy(args.session)) throw new Error("pos118_food_policy_disabled");
  const route = await resolvePos118DirectFoodRoute(args.auth,args.session);
  if (!route) throw new Error("pos118_food_order_route_disabled");
  const db = getSupabaseServiceClient();
  const {tenant_id,branch_id} = args.session;
  const {data:order,error:orderError}=await db.from("orders")
    .select("id,order_no,order_type,table_id,shift_id,status,updated_at,channel")
    .eq("id",args.orderId).eq("tenant_id",tenant_id).eq("branch_id",branch_id).maybeSingle();
  if (orderError || !order || order.status !== "queued" || !["dine_in","takeaway"].includes(order.order_type) || order.channel === "table_qr") throw new Error("pos118_food_order_not_queued");
  if(!args.session.shift_id || order.shift_id!==args.session.shift_id)throw new Error("pos118_food_order_shift_invalid");
  const origin=await db.from("pos118_food_order_origin").select("order_id")
    .eq("order_id",order.id).eq("tenant_id",tenant_id).eq("branch_id",branch_id)
    .eq("shift_id",args.session.shift_id).eq("device_id",args.session.device_id!).maybeSingle();
  if(origin.error || !origin.data)throw new Error("pos118_food_order_origin_invalid");
  const [shift,lines,profile,branch,table]=await Promise.all([
    db.from("shifts").select("id").eq("id",order.shift_id).eq("tenant_id",tenant_id).eq("branch_id",branch_id).eq("device_code","POS-118").eq("status","open").maybeSingle(),
    db.from("order_items").select("id,name,product_id,quantity,notes,metadata").eq("order_id",order.id).eq("tenant_id",tenant_id).eq("branch_id",branch_id).gt("quantity",0).order("id"),
    loadReceiptStoreProfile(tenant_id),db.from("branches").select("name").eq("id",branch_id).eq("tenant_id",tenant_id).maybeSingle(),
    order.table_id ? db.from("dining_tables").select("table_code").eq("id",order.table_id).eq("tenant_id",tenant_id).eq("branch_id",branch_id).maybeSingle() : Promise.resolve({data:null,error:null})
  ]);
  if (branch.error || !branch.data || shift.error || !shift.data || lines.error || !lines.data?.length || table.error || (order.table_id && !table.data)) throw new Error("pos118_food_order_snapshot_unavailable");
  const liveLines=lines.data.filter(row=>asRecord(row.metadata).bill_line_state!=="cancelled");
  const missingIds=[...new Set(liveLines.filter(row=>!String(row.name??"").trim()).map(row=>String(row.product_id)))];
  const catalog=missingIds.length?await db.from("products").select("id,name").eq("tenant_id",tenant_id).eq("branch_id",branch_id).in("id",missingIds):{data:[],error:null};
  if(catalog.error)throw new Error("pos118_food_order_snapshot_unavailable");
  const names=new Map((catalog.data??[]).map(row=>[String(row.id),String(row.name??"").trim()]));
  const items=liveLines.map(row=>({name:String(row.name??"").trim()||names.get(String(row.product_id))||"",quantity:Number(row.quantity),notes:typeof row.notes==="string"?row.notes:null,productId:String(row.product_id)}));
  if (!items.length || items.some(row=>!row.name || !Number.isFinite(row.quantity) || row.quantity<=0)) throw new Error("pos118_food_order_invalid_items");
  const check=await db.from("orders").select("status,updated_at").eq("id",order.id).eq("tenant_id",tenant_id).eq("branch_id",branch_id).maybeSingle();
  if (check.error || check.data?.status!=="queued" || check.data.updated_at!==order.updated_at) throw new Error("pos118_food_order_changed");
  // Digest the actual saved item snapshot, not a mutable client payload; replay
  // of the same order contents resolves to the same queued job.
  const revision=createHash("sha256").update(JSON.stringify(items.map(x=>JSON.stringify(x)).sort())).digest("hex").slice(0,24);
  const html=renderKitchenTicketHtml({directFoodOrder:true,languageCode:"th",storeName:profile?.display_name??profile?.name??branch.data?.name??"ร้านฮั้วก๋วยเตี๋ยว",branchName:branch.data?.name??"สาขา 002",zoneName:"",zoneCode:"",queueNo:0,roundNo:1,orderNo:order.order_no,orderType:order.order_type,tableLabel:table.data?.table_code??null,ticketId:order.id,eventType:"new",createdAtIso:order.updated_at,paperWidthMm:80,items});
  const job=await enqueuePrintJob({auth:args.auth,printer:route.printer,orderId:order.id,kitchenTicketId:null,idempotencyKey:`food:${order.id}:${revision}:${route.printer.id}`,printerRole:"receipt",maxRetryCount:1,payloadText:`ใบรายการอาหาร ${order.order_no}`,payloadJson:{document_type:"food_order",order_no:order.order_no,items},metadata:{request_source:"pos_food_order_confirm",document_type:"food_order",paper_width_mm:80,payload_format:"receipt_html_v1",payload_html:html,routing_source:"assignment",routing_purpose:"receipt",routing_printer_device_id:route.printerDeviceId,routing_runtime_device_code:route.runtimeDeviceCode,copy_number:1,copy_count:1}});
  return [job];
}
