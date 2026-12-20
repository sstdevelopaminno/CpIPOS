import "server-only";
import { createHash } from "node:crypto";
import type { AuthContext } from "@/lib/auth-context";
import type { PosSessionRow } from "@/lib/pos-session-guard";
import { isPos118PrintScope } from "@/lib/printing/pos118-checkout-print-status";
import { enqueuePrintJob } from "@/lib/printing/print-service";
import { resolvePrinterRoutes } from "@/lib/printing/printer-routing-service";
import { loadReceiptStoreProfile } from "@/lib/services/store-profile-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { renderKitchenTicketHtml } from "./direct-food-template";
function asRecord(value:unknown):Record<string,unknown>{return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};}
/** Private POS-118 direct food slip, routed only to the already qualified 49:AE
 * receipt assignment. No kitchen ticket, no payment, no fallback, no drawer. */
export async function resolvePos118DirectFoodRoute(auth: AuthContext, session: PosSessionRow) {
  if (!isPos118PrintScope(session) || auth.tenantId !== session.tenant_id || auth.branchId !== session.branch_id ||
      session.device_id !== "03af6b52-18e3-4a55-a480-8d10ba51d354") return null;
  const routes = await resolvePrinterRoutes({auth, purpose:"receipt", runtimeDeviceCode:session.device_code, legacyRole:"receipt"});
  if (routes.length !== 1) return null;
  const route = routes[0], m = asRecord(route.printer.metadata);
  if (route.source !== "assignment" || route.printer.id !== "02ee72c8-083f-4c6c-a101-2acddd6b5a5a" ||
      route.printerDeviceId !== "b9833c1f-9c4d-4563-9f55-bd8122e4831a" || route.runtimeDeviceCode !== "POS-118" ||
      route.copies !== 1 || route.printer.printer_role !== "receipt" || !route.printer.enabled ||
      route.printer.connection_type !== "BLUETOOTH_BRIDGE" || route.printer.paper_width_mm !== 80 ||
      m.bluetooth_address !== "AB:0A:01:6C:49:AE" ||
      (m.bluetooth_mac && m.bluetooth_mac !== "AB:0A:01:6C:49:AE") ||
      m.transport_mode !== "bluetooth" || m.qa_only !== true || m.qa55_live_receipt_enabled !== true ||
      m.qa56_food_order_enabled !== true || m.qa55_raster_mode !== "group192-5ms-qa55" ||
      m.auto_cut !== true || m.agent_device_code !== "POS-118" || m.print_mode !== "agent" || m.server_direct_print === true || m.process_on_server === true) return null;
  return route;
}

export async function queuePos118DirectFoodOrder(args: { auth: AuthContext; session: PosSessionRow; orderId: string }) {
  const route = await resolvePos118DirectFoodRoute(args.auth,args.session);
  if (!route) throw new Error("pos118_food_order_route_disabled");
  const db = getSupabaseServiceClient();
  const {tenant_id,branch_id} = args.session;
  const {data:order,error:orderError}=await db.from("orders")
    .select("id,order_no,order_type,table_id,shift_id,status,updated_at,channel")
    .eq("id",args.orderId).eq("tenant_id",tenant_id).eq("branch_id",branch_id).maybeSingle();
  if (orderError || !order || order.status !== "queued" || !["dine_in","takeaway"].includes(order.order_type) || order.channel === "table_qr") throw new Error("pos118_food_order_not_queued");
  const [shift,lines,profile,branch,table]=await Promise.all([
    db.from("shifts").select("id").eq("id",order.shift_id).eq("tenant_id",tenant_id).eq("branch_id",branch_id).eq("device_code","POS-118").eq("status","open").maybeSingle(),
    db.from("order_items").select("id,name,product_id,quantity,notes,metadata").eq("order_id",order.id).eq("tenant_id",tenant_id).eq("branch_id",branch_id).gt("quantity",0).order("id"),
    loadReceiptStoreProfile(tenant_id),db.from("branches").select("name").eq("id",branch_id).eq("tenant_id",tenant_id).maybeSingle(),
    order.table_id ? db.from("dining_tables").select("table_code").eq("id",order.table_id).eq("tenant_id",tenant_id).eq("branch_id",branch_id).maybeSingle() : Promise.resolve({data:null,error:null})
  ]);
  if (branch.error || !branch.data || shift.error || !shift.data || lines.error || !lines.data?.length || table.error || (order.table_id && !table.data)) throw new Error("pos118_food_order_snapshot_unavailable");
  const items=lines.data.filter(row=>asRecord(row.metadata).bill_line_state!=="cancelled").map(row=>({name:String(row.name??"").trim(),quantity:Number(row.quantity),notes:typeof row.notes==="string"?row.notes:null,productId:String(row.product_id)}));
  if (!items.length || items.some(row=>!row.name || !Number.isFinite(row.quantity) || row.quantity<=0)) throw new Error("pos118_food_order_invalid_items");
  const check=await db.from("orders").select("status,updated_at").eq("id",order.id).eq("tenant_id",tenant_id).eq("branch_id",branch_id).maybeSingle();
  if (check.error || check.data?.status!=="queued" || check.data.updated_at!==order.updated_at) throw new Error("pos118_food_order_changed");
  // Digest the actual saved item snapshot, not a mutable client payload; replay
  // of the same order contents resolves to the same queued job.
  const revision=createHash("sha256").update(JSON.stringify(items.map(x=>JSON.stringify(x)).sort())).digest("hex").slice(0,24);
  const html=renderKitchenTicketHtml({directFoodOrder:true,languageCode:"th",storeName:profile?.display_name??profile?.name??branch.data?.name??"ร้านฮั้วก๋วยเตี๋ยว",branchName:branch.data?.name??"สาขา 002",zoneName:"",zoneCode:"",queueNo:0,roundNo:1,orderNo:order.order_no,orderType:order.order_type,tableLabel:table.data?.table_code??null,ticketId:order.id,eventType:"new",createdAtIso:order.updated_at,paperWidthMm:80,items});
  const job=await enqueuePrintJob({auth:args.auth,printer:route.printer,orderId:order.id,kitchenTicketId:null,idempotencyKey:`food:${order.id}:${revision}:${route.printer.id}`,printerRole:"receipt",payloadText:`ใบรายการอาหาร ${order.order_no}`,payloadJson:{document_type:"food_order",order_no:order.order_no,items},metadata:{request_source:"pos_food_order_confirm",document_type:"food_order",paper_width_mm:80,payload_format:"receipt_html_v1",payload_html:html,routing_source:"assignment",routing_purpose:"receipt",routing_printer_device_id:route.printerDeviceId,routing_runtime_device_code:route.runtimeDeviceCode,copy_number:1,copy_count:1}});
  return [job];
}
