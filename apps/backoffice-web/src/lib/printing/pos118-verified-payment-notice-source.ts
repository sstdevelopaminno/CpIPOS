import "server-only";

import { getPosApiAuthContext } from "@/lib/pos-api-auth";
import { requirePosApiFeature } from "@/lib/pos-api-feature-guard";
import { loadPosRuntimeDevicePolicyForSession } from "@/lib/pos-device-status";
import { requirePosSession } from "@/lib/pos-session-guard";
import { filterBillingDocumentItems } from "@/lib/billing-document-policy";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isPos118PrintScope, POS118_DEVICE_ID, POS118_UUID } from "./pos118-checkout-print-status";
import { activePos118NoticeLineQuery, canonicalPos118Notice, POS118_NOTICE_ITEM_LIMIT, type NoticeOrderRow, type NoticeItemRow } from "./pos118-verified-payment-notice";

/**
 * Unmounted candidate: read a canonical unpaid bill from the exact registered
 * POS-118 only. No route exports, queue writes, device changes or live calls
 * occur until a separately reviewed caller is integrated.
 *
 * The later enqueue path must atomically check the order/payment snapshot and
 * job idempotency. This read alone is not a substitute for that transaction.
 */
export async function loadPos118VerifiedPaymentNotice(orderId: string, expectedSessionId?: string) {
  const scope = await requirePosSession();
  const session=scope.session;
  if ((expectedSessionId!==undefined && expectedSessionId!==session.id) ||
      !POS118_UUID.test(orderId) || !isPos118PrintScope(session) ||
      session.device_id!==POS118_DEVICE_ID || !session.shift_id ||
      !["owner","manager","staff"].includes(session.role)) throw new Error("pos118_notice_scope_denied");
  const auth=await getPosApiAuthContext({requireBranchScope:true,requiredPermissions:["sales:enter","sale:create","receipts:view"]});
  if(auth.tenantId!==session.tenant_id || auth.branchId!==session.branch_id ||
      auth.userId!==session.user_id || auth.branchRole!==session.role) throw new Error("pos118_notice_scope_denied");
  await requirePosApiFeature(auth,"core_pos_sales");

  const db=getSupabaseServiceClient();
  const bound=(table:string)=>db.from(table).select("id,status").eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id);
  const [policy,device,shift]=await Promise.all([
    loadPosRuntimeDevicePolicyForSession(session),
    bound("branch_devices").eq("id",POS118_DEVICE_ID).eq("device_code","POS-118").maybeSingle(),
    bound("shifts").eq("id",session.shift_id).eq("device_code","POS-118").maybeSingle()
  ]);
  if(device.error || shift.error || device.data?.status!=="active" || shift.data?.status!=="open" ||
      policy.status!=="active" || policy.block_sales) throw new Error("pos118_notice_station_unavailable");

  const orderSelect="id,tenant_id,branch_id,shift_id,order_no,status,total_amount,grand_total,paid_total,discount_amount,tax_total,payment_completed_at,created_at,updated_at,table_id";
  const readOrder=()=>db.from("orders").select(orderSelect)
    .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id)
    .eq("shift_id",session.shift_id!).eq("id",orderId);
  const first=await readOrder().maybeSingle<NoticeOrderRow>();
  if(first.error || !first.data) throw new Error("pos118_notice_order_unavailable");
  const order=first.data;

  const [lines,payments,table]=await Promise.all([
    activePos118NoticeLineQuery(db.from("order_items").select("id,tenant_id,branch_id,order_id,name,quantity,unit_price,line_total,notes")
      .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("order_id",orderId))
      .order("created_at").order("id").limit(POS118_NOTICE_ITEM_LIMIT+1).returns<NoticeItemRow[]>(),
    db.from("payments").select("id").eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("order_id",orderId).limit(1),
    order.table_id?db.from("dining_tables").select("table_code,is_active")
      .eq("tenant_id",session.tenant_id).eq("branch_id",session.branch_id).eq("id",order.table_id).maybeSingle():Promise.resolve(null)
  ]);
  if(lines.error || payments.error || !lines.data || !payments.data ||
      (order.table_id && (table?.error || !table?.data?.is_active)) ||
      lines.data.length>POS118_NOTICE_ITEM_LIMIT) throw new Error("pos118_notice_snapshot_unavailable");

  const filtered=filterBillingDocumentItems(lines.data,{tenantCode:scope.tenant?.code,tenantMetadata:scope.tenant?.metadata},item=>item.unit_price);
  const fresh=await readOrder().eq("updated_at",order.updated_at).maybeSingle<NoticeOrderRow>();
  if(fresh.error || !fresh.data || JSON.stringify(fresh.data)!==JSON.stringify(order)) throw new Error("pos118_notice_snapshot_changed");
  const notice=canonicalPos118Notice({
    context:{tenantId:session.tenant_id,branchId:session.branch_id,shiftId:session.shift_id,orderId},
    order, items:filtered, tableLabel:table?.data?.table_code??null,
    hasPaymentRecord:payments.data.length>0
  });
  // Compare the original active item rows inside the enqueue transaction,
  // before display-only filtering. Ordered UUID keys make JSONB equality
  // deterministic; non-representable/changed values fail closed at enqueue.
  const rawItems=lines.data.slice().sort((a,b)=>a.id.localeCompare(b.id)).map(item=>({
    id:item.id,name:item.name,quantity:Number(item.quantity),unit_price:Number(item.unit_price),
    line_total:Number(item.line_total),notes:item.notes
  }));
  return {...notice, rawItems, tableId:order.table_id};
}

