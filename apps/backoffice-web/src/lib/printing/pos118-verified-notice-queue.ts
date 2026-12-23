import "server-only";

import type { PosSessionScope } from "@/lib/pos-session-guard";
import { getPosApiAuthContext } from "@/lib/pos-api-auth";
import { requirePosApiFeature } from "@/lib/pos-api-feature-guard";
import { loadPosRuntimeDevicePolicyForSession } from "@/lib/pos-device-status";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { loadReceiptStoreProfile } from "@/lib/services/store-profile-service";
import { renderPaymentNoticeHtml } from "@/lib/printing/payment-notice-html-template";
import { isPos118PrintScope, POS118_DEVICE_ID, POS118_PRINT_PROFILE_IDS, POS118_UUID } from "./pos118-checkout-print-status";
import { POS118_NOTICE_SOURCE } from "./pos118-verified-payment-notice";
import { loadPos118VerifiedPaymentNotice } from "./pos118-verified-payment-notice-source";
import { getReadyPos118VerifiedNoticeRoute } from "./pos118-verified-payment-notice-readiness";
import { loadPos118VerifiedNoticeQr } from "./pos118-verified-notice-qr";

const RPC = "enqueue_pos118_verified_notice_tx";
const PROFILE = POS118_PRINT_PROFILE_IDS[1];
type QueueRow = { job_id: string; job_status: string; reused: boolean };
export class Pos118NoticeQueueError extends Error {
  constructor(readonly code:string,readonly status:number=409) { super(code); }
}

function stop(code:string,status=409):never { throw new Pos118NoticeQueueError(code,status); }

/**
 * Candidate server caller. This is dormant unless the separately approved
 * exact station profile flag is enabled, or a prior private job needs read-
 * only recovery. The SQL candidate must pass isolated tests and be installed
 * before activation. Never contains caller totals/QR/HTML or activates profiles.
 */
export async function maybeQueuePos118VerifiedNotice(scope:PosSessionScope, orderId:unknown) {
  const s=scope.session;
  if(!isPos118PrintScope(s)||s.device_id!==POS118_DEVICE_ID) return null;
  const db=getSupabaseServiceClient();
  const validId=typeof orderId==="string"&&POS118_UUID.test(orderId);
  const [profile,prior]=await Promise.all([
    db.from("printer_profiles").select("id,metadata").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id).eq("id",PROFILE).maybeSingle(),
    validId?db.from("print_jobs").select("id,metadata").eq("tenant_id",s.tenant_id).eq("branch_id",s.branch_id)
      .eq("order_id",orderId).in("printer_id",[...POS118_PRINT_PROFILE_IDS])
      .eq("printer_role","receipt").eq("connection_type","BLUETOOTH_BRIDGE")
      .eq("metadata->>routing_runtime_device_code","POS-118")
      .in("metadata->>request_source",[POS118_NOTICE_SOURCE,"pos_payment_notice"]).limit(3):Promise.resolve({data:[],error:null})
  ]);
  if(profile.error||prior.error) stop("pos118_notice_status_unavailable",503);
  const enabled=profile.data?.metadata?.qa61_verified_payment_notice_enabled===true;
  const rows=prior.data??[];
  const priorPrivate=rows.some(j=>j.metadata?.request_source===POS118_NOTICE_SOURCE);
  // Preserve the existing POS-118 legacy route before explicit activation.
  // Once a private job exists, never fall back even when activation is revoked.
  if(!enabled&&!priorPrivate) return null;
  if(!validId) stop("pos118_notice_order_required",422);
  if(s.status!=="active"||!s.shift_id||!["owner","manager","staff"].includes(s.role)) stop("pos118_notice_scope_denied",403);
  const auth=await getPosApiAuthContext({requireBranchScope:true,requiredPermissions:["sales:enter","sale:create","receipts:view"]});
  if(auth.tenantId!==s.tenant_id||auth.branchId!==s.branch_id||auth.userId!==s.user_id||auth.branchRole!==s.role) stop("pos118_notice_scope_denied",403);
  await requirePosApiFeature(auth,"core_pos_sales");
  const policy=await loadPosRuntimeDevicePolicyForSession(s);
  if(policy.status!=="active"||policy.block_sales) stop("pos118_notice_station_unavailable",403);

  const base={p_session_id:s.id,p_user_id:s.user_id,p_shift_id:s.shift_id,p_order_id:orderId};
  const call=async (fields:{
    p_order_version:string|null;p_order_no:string|null;p_amount:number|null;p_discount:number|null;p_tax:number|null;
    p_table_id:string|null;p_table_label:string|null;p_items_snapshot:unknown;p_account_id:string|null;
    p_account_version:string|null;p_payload_html:string|null;
  })=>{
    const result=await db.rpc(RPC,{...base,...fields});
    if(result.error) {
      // Whitelist safe failures; unknown errors do not expose SQL or fall back.
      const code=String(result.error.message??"");
      const known=new Set(["pos118_notice_scope_denied","pos118_notice_order_unavailable",
        "pos118_notice_station_unavailable","pos118_notice_snapshot_changed","pos118_notice_idempotency_conflict",
        "pos118_notice_previous_jobs_ambiguous","pos118_notice_payment_account_unverified","pos118_notice_printer_unavailable",
        "pos118_notice_payload_invalid"]);
      stop(known.has(code)?code:"pos118_notice_enqueue_unavailable",known.has(code)?409:503);
    }
    const data=result.data as QueueRow[]|null;
    const row=data?.[0];
    if(data?.length!==1||!row||!POS118_UUID.test(row.job_id)||typeof row.reused!=="boolean")
      stop("pos118_notice_enqueue_unavailable",503);
    return {queued:true,print_jobs_queued:1,new_jobs_queued:row.reused?0:1,job_ids:[row.job_id],reused:row.reused};
  };

  if(rows.length>0) {
    // Status-only RPC: null snapshot cannot create a job. It can only return an
    // existing exact private/legacy job bound to the active shift.
    return call({p_order_version:null,p_order_no:null,p_amount:null,p_discount:null,p_tax:null,p_table_id:null,
      p_table_label:null,p_items_snapshot:null,p_account_id:null,p_account_version:null,p_payload_html:null});
  }
  if(!enabled) stop("pos118_notice_printer_unavailable");
  const [route,snapshot,store]=await Promise.all([
    getReadyPos118VerifiedNoticeRoute(auth,s),
    loadPos118VerifiedPaymentNotice(orderId,s.id),
    loadReceiptStoreProfile(s.tenant_id)
  ]);
  if(!route) stop("pos118_notice_printer_unavailable");
  const qr=await loadPos118VerifiedNoticeQr(auth,s,snapshot);
  if(qr.orderId!==snapshot.order.id||qr.orderVersion!==snapshot.orderVersion) stop("pos118_notice_snapshot_changed");
  const branchName=scope.branch?.name?.trim()||"POS-118";
  const html=renderPaymentNoticeHtml({
    paperWidthMm:80,languageCode:"th",currencyCode:"THB",
    storeName:store?.display_name||store?.name||scope.tenant?.name||branchName,
    branchName,storeAddress:store?.company_address||null,storePhone:store?.contact_phone||null,
    logoUrl:store?.logo_url||null,sellerName:scope.user.full_name?.trim()||"พนักงาน",
    tableLabel:snapshot.order.table_label,orderNo:snapshot.order.order_no,createdAtIso:snapshot.order.created_at,
    items:snapshot.items,discountAmount:snapshot.order.discount_amount,taxAmount:snapshot.order.tax_amount,
    totalAmount:snapshot.order.total_amount,accountLabel:qr.accountLabel,promptPayLabel:qr.promptPayLabel,qrDataUri:qr.qrDataUri
  });
  return call({p_order_version:snapshot.orderVersion,p_order_no:snapshot.order.order_no,p_amount:snapshot.order.total_amount,
    p_discount:snapshot.order.discount_amount,p_tax:snapshot.order.tax_amount,p_table_id:snapshot.tableId,
    p_table_label:snapshot.order.table_label,p_items_snapshot:snapshot.rawItems,p_account_id:qr.accountId,
    p_account_version:qr.accountVersion,p_payload_html:html});
}
