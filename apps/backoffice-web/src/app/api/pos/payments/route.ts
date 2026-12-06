import {checkRwLegacyWriteFence} from "@/lib/server/rw-legacy-write-fence";
import { hasUnreleasedRwCheckout } from "@/lib/retail-wholesale/canonical-boundary";
import type { PaymentMethod } from "@pos/shared-types";
import { after } from "next/server";
import { getCurrentLanguage } from "@/lib/i18n";
import { appendAuditLog } from "@/lib/audit-log";
import { filterBillingDocumentItems } from "@/lib/billing-document-policy";
import { getPosApiAuthContext } from "@/lib/pos-api-auth";
import { getDevicePolicyBlockMessage, loadPosRuntimeDevicePolicyForSession } from "@/lib/pos-device-status";
import { requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { fail, ok } from "@/lib/http";
import { invalidatePosScopeRuntimeCaches } from "@/lib/pos-cache-invalidation";
import { appendPosDeadLetter, POS_GUARDS } from "@/lib/pos-resilience";
import { openCashDrawerController } from "@/lib/printing/cash-drawer-controller-service";
import { prepareRoutedSalesReceiptContext, queueRoutedSalesReceipt } from "@/lib/printing/routed-print-service";
import { invalidatePosSalesListCacheForScope } from "@/lib/services/pos-sales-list-service";
import { executeCompletePosPaymentTransaction } from "@/lib/services/pos-sales-service";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { summarizePosTender } from "@/lib/pos-payment-tender";
import { requireOpticalRetailEntitlement } from "@/lib/server/optical-entitlement";
import { executeOpticalCashTenderCandidate } from "@/lib/optical/optical-cash-tender-api";

type CompletePaymentPayload = {
  order_id: string;
  payment_lines: Array<{
    method: PaymentMethod;
    amount: number;
    reference_no?: string | null;
  }>;
  transfer_verification_id?: string | null;
  transfer_override_approval_id?: string | null;
  skip_transfer_verification?: boolean;
  cash_received?: number;
  change_amount?: number;
};

type TransferVerificationRow = {
  id: string;
  verification_status: "passed" | "failed" | "override_passed" | "error";
  checks: { passed?: boolean } | null;
  override_approval_id: string | null;
  verified_by: string;
};

type ApprovalRow = {
  id: string;
  action: string;
  target_table: string;
  target_id: string | null;
  approved_by: string;
  expires_at: string;
};

type PaymentOrderLookupRow = {
  id: string;
  order_type: string;
  table_id: string | null;
  external_order_code: string | null;
};

function isMissingColumnError(message: string, column: string): boolean {
  const normalized = message.toLowerCase();
  return normalized.includes(column.toLowerCase()) && (normalized.includes("column") || normalized.includes("schema cache"));
}

export async function GET(req: Request) {
  try {
    const auth = await getPosApiAuthContext({ requireBranchScope: true, requiredPermission: "receipts:view" });
    const supabase = getSupabaseServiceClient();
    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status")?.trim() || "queued";

    const { data, error } = await supabase
      .from("orders")
      .select("id,order_no,order_type,customer_name,total_amount,status,created_at")
      .eq("tenant_id", auth.tenantId!)
      .eq("branch_id", auth.branchId!)
      .eq("status", status)
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) return fail("payments_order_query_failed", error.message, 500);
    return ok({ items: data ?? [] });
  } catch (error) {
    return fail("unauthorized", error instanceof Error ? error.message : "Authentication failed.", 401);
  }
}

export async function POST(req: Request) {
  const startedAt = Date.now();
  try {
    const scope = await requirePosSession();
    requirePermission(scope, "receipts:view");
    const rwFence=await checkRwLegacyWriteFence(scope.session.tenant_id,scope.session.branch_id);
    if(rwFence)return fail(rwFence.code,rwFence.message,rwFence.status);
    const devicePolicy = await loadPosRuntimeDevicePolicyForSession(scope.session);
    if (devicePolicy.block_sales) {
      const response = fail(devicePolicy.reason_code ?? "pos_device_unavailable", getDevicePolicyBlockMessage(devicePolicy), 423);
      response.headers.set("x-pos-payments-device-status", devicePolicy.status);
      response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
      return response;
    }
    const auth = await getPosApiAuthContext({ requireBranchScope: true, requiredPermission: "receipts:view" });
    const supabase = getSupabaseServiceClient();
    const body = (await req.json()) as CompletePaymentPayload;
    // Capture before the mutation, so deferred printing cannot lose request language.
    const receiptLanguage = await getCurrentLanguage().catch(()=>"th" as const);
    if (hasUnreleasedRwCheckout(body)) return fail("rw_canonical_checkout_not_released", "RW unit/credit extension is not released; use existing POS checkout.", 409);

    if (!body.order_id) {
      const response = fail("missing_order_id", "order_id is required.", 422);
      response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
      return response;
    }
    if (!Array.isArray(body.payment_lines) || body.payment_lines.length === 0) {
      const response = fail("payment_lines_required", "At least one payment line is required.", 422);
      response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
      return response;
    }

    const { data: paymentOrder, error: paymentOrderError } = await supabase
      .from("orders")
      .select("id,order_type,table_id,external_order_code")
      .eq("tenant_id", auth.tenantId!)
      .eq("branch_id", auth.branchId!)
      .eq("id", body.order_id)
      .maybeSingle<PaymentOrderLookupRow>();
    if (paymentOrderError) {
      const response = fail("order_query_failed", paymentOrderError.message, 500);
      response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
      return response;
    }
    if (!paymentOrder) {
      const response = fail("order_not_found", "Order not found in current branch.", 404);
      response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
      return response;
    }
    const paymentMethod = body.payment_lines[0]?.method ?? "cash";
    const { hasCash, hasBankTransfer, cashDue, cashReceivedAmount, changeAmount } =
      summarizePosTender(body.payment_lines, body.cash_received);
    if (hasCash && (!Number.isFinite(cashReceivedAmount) || cashReceivedAmount + 0.009 < cashDue)) {
      const response = fail("cash_received_insufficient", "Cash received must be greater than or equal to the payment amount.", 422);
      response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
      return response;
    }

    let transferVerification: TransferVerificationRow | null = null;
    let overrideApproval: ApprovalRow | null = null;
    let usedTransferOverride = false;
    let usedQrOnlyTransfer = false;
    if (hasBankTransfer) {
      const transferVerificationId = body.transfer_verification_id?.trim();
      const allowQrOnlyTransfer = body.skip_transfer_verification === true;
      if (!transferVerificationId) {
        if (!allowQrOnlyTransfer) {
          const response = fail("transfer_verification_required", "Bank transfer payment requires a verified transfer slip, override approval, or QR-only confirmation.", 422);
          response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
          return response;
        }
        usedQrOnlyTransfer = true;
      } else {
        const { data: verificationRow, error: verificationError } = await supabase
          .from("transfer_payment_verifications")
          .select("id,verification_status,checks,override_approval_id,verified_by")
          .eq("tenant_id", auth.tenantId!)
          .eq("branch_id", auth.branchId!)
          .eq("order_id", body.order_id)
          .eq("id", transferVerificationId)
          .maybeSingle<TransferVerificationRow>();
        if (verificationError) {
          const response = fail("transfer_verification_query_failed", verificationError.message, 500);
          response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
          return response;
        }
        if (!verificationRow) {
          const response = fail("transfer_verification_not_found", "Transfer verification record was not found for this order.", 404);
          response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
          return response;
        }

        transferVerification = verificationRow;
        const checksPassed = verificationRow.verification_status === "passed" || verificationRow.verification_status === "override_passed" || verificationRow.checks?.passed === true;
        if (!checksPassed) {
          const overrideApprovalId = body.transfer_override_approval_id?.trim();
          if (!overrideApprovalId) {
            const response = fail("transfer_override_required", "Transfer verification failed. Manager/owner/IT Admin override approval is required.", 403);
            response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
            return response;
          }

          const { data: approvalRow, error: approvalError } = await supabase
            .from("manager_pin_approvals")
            .select("id,action,target_table,target_id,approved_by,expires_at")
            .eq("tenant_id", auth.tenantId!)
            .eq("branch_id", auth.branchId!)
            .eq("id", overrideApprovalId)
            .maybeSingle<ApprovalRow>();
          if (approvalError) {
            const response = fail("transfer_override_approval_query_failed", approvalError.message, 500);
            response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
            return response;
          }
          if (!approvalRow || approvalRow.action !== "transfer_payment_override") {
            const response = fail("transfer_override_approval_invalid", "Transfer override approval is invalid.", 403);
            response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
            return response;
          }
          if (approvalRow.target_table !== "orders" || approvalRow.target_id !== body.order_id) {
            const response = fail("transfer_override_target_mismatch", "Transfer override approval does not match this order.", 403);
            response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
            return response;
          }
          const expiresAt = new Date(approvalRow.expires_at).getTime();
          if (Number.isNaN(expiresAt) || expiresAt <= Date.now()) {
            const response = fail("transfer_override_approval_expired", "Transfer override approval has expired.", 403);
            response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
            return response;
          }
          overrideApproval = approvalRow;
          usedTransferOverride = true;
        }
      }
    }

    const suppliedRequestKey=req.headers.get("x-idempotency-key")?.trim();
    const requestGroupId = suppliedRequestKey || crypto.randomUUID();
    // Pilot candidate only. Do not enable before SQL migration, writer-fence and recovery gates.
    const opticalTenderPilot=process.env.OPTICAL_IMMUTABLE_CASH_TENDER_ENABLED==="true"
      &&Boolean(auth.tenantId&&await requireOpticalRetailEntitlement(auth.tenantId));
    if(opticalTenderPilot&&hasCash&&(body.payment_lines.length!==1||paymentMethod!=="cash"))
      return fail("optical_tender_mixed_unsupported","Mixed tender requires audited recovery. Do not collect payment twice.",409);
    const atomicOpticalCash=opticalTenderPilot&&hasCash;
    const atomicTender=atomicOpticalCash?await executeOpticalCashTenderCandidate({
      tenantId:auth.tenantId!,branchId:auth.branchId!,actorId:auth.userId,orderId:body.order_id,
      requestKey:suppliedRequestKey,amount:body.payment_lines[0]?.amount,received:body.cash_received,
      invoke:async args=>{const result=await supabase.rpc("optical_complete_cash_tender_v1",args);return {data:result.data,error:result.error};}
    }):null;
    if(atomicTender&&!atomicTender.ok){
      const metadata={detail:atomicTender.diagnostic,request_group_id:suppliedRequestKey??null,reason:atomicTender.code};
      const auditContext={tenantId:auth.tenantId!,branchId:auth.branchId!,actorUserId:auth.userId,actorRole:auth.branchRole??auth.platformRole,targetTable:"payments",targetId:body.order_id,metadata};
      const [failureAudit,deadLetter]=await Promise.all([
        appendAuditLog({...auditContext,action:"pos_payment_failed"}),
        appendAuditLog({...auditContext,action:"pos_payment_dead_letter"})
      ]);
      if(!failureAudit.inserted||!deadLetter.inserted)
        return fail("optical_tender_audit_unavailable","Payment outcome or audit not verified. Do not collect again. Review original bill.",503);
      return fail(atomicTender.code,atomicTender.message,atomicTender.status);
    }
    const txResult = atomicTender?.ok?{ok:true as const,data:atomicTender.data}:await executeCompletePosPaymentTransaction({ auth, input: { order_id: body.order_id, payment_lines: body.payment_lines }, requestGroupId });
    if (!txResult.ok) {
      const response = fail(txResult.code, txResult.message, txResult.status);
      response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
      return response;
    }

    const duplicatePaymentReplay = txResult.data.duplicate_request === true;
    let receivedAmount = atomicTender?.ok?atomicTender.received:cashReceivedAmount;
    const persistedChangeAmount=atomicTender?.ok?atomicTender.change:changeAmount;
    let receiptChangeAmount=persistedChangeAmount;
    if(opticalTenderPilot&&duplicatePaymentReplay&&!atomicOpticalCash){
      const persisted=await supabase.from("orders").select("cash_received,change_amount").eq("tenant_id",auth.tenantId!).eq("branch_id",auth.branchId!).eq("id",body.order_id).maybeSingle();
      if(persisted.error||!persisted.data||persisted.data.cash_received===null||persisted.data.change_amount===null)return fail("optical_tender_reconciliation_required","Original tender not verified. Review the bill before retrying.",409);
      receivedAmount=Number(persisted.data.cash_received);receiptChangeAmount=Number(persisted.data.change_amount);
      if(!Number.isFinite(receivedAmount)||!Number.isFinite(receiptChangeAmount))return fail("optical_tender_reconciliation_required","Original tender not verified.",409);
    }
    // Never trust a browser-supplied change amount or count transfer funds as cash.
    if(!atomicOpticalCash&&!(opticalTenderPilot&&duplicatePaymentReplay)){
    const { error: orderSnapshotUpdateError } = await supabase
      .from("orders")
      .update({ cash_received: receivedAmount, change_amount: receiptChangeAmount, payment_completed_at: new Date().toISOString(), payment_completed_by: auth.userId })
      .eq("tenant_id", auth.tenantId!)
      .eq("branch_id", auth.branchId!)
      .eq("id", body.order_id);
    if (orderSnapshotUpdateError) {
      const normalized = orderSnapshotUpdateError.message.toLowerCase();
      const missingColumn = normalized.includes("cash_received") || normalized.includes("change_amount") || normalized.includes("payment_completed_at") || normalized.includes("payment_completed_by");
      if (!missingColumn) {
        const response = fail("order_snapshot_update_failed", orderSnapshotUpdateError.message, 500);
        response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
        return response;
      }
    }

    }
    if (hasBankTransfer && transferVerification && !(opticalTenderPilot&&duplicatePaymentReplay)) {
      if (usedTransferOverride && overrideApproval) {
        await supabase.from("transfer_payment_verifications").update({ verification_status: "override_passed", override_approval_id: overrideApproval.id, override_by: overrideApproval.approved_by }).eq("tenant_id", auth.tenantId!).eq("branch_id", auth.branchId!).eq("id", transferVerification.id);
        void appendAuditLog({ tenantId: auth.tenantId!, branchId: auth.branchId!, actorUserId: auth.userId, actorRole: auth.branchRole ?? auth.platformRole, action: "transfer_payment_override_used", targetTable: "transfer_payment_verifications", targetId: transferVerification.id, overrideByUserId: overrideApproval.approved_by, metadata: { order_id: body.order_id, approval_id: overrideApproval.id } });
      } else {
        void appendAuditLog({ tenantId: auth.tenantId!, branchId: auth.branchId!, actorUserId: auth.userId, actorRole: auth.branchRole ?? auth.platformRole, action: "transfer_payment_verified_complete", targetTable: "transfer_payment_verifications", targetId: transferVerification.id, metadata: { order_id: body.order_id } });
      }

      const { error: paymentLinkError } = await supabase
        .from("payments")
        .update({ transfer_verification_id: transferVerification.id, transfer_override_approval_id: usedTransferOverride ? overrideApproval?.id ?? null : null })
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", auth.branchId!)
        .eq("order_id", body.order_id)
        .eq("request_group_id", requestGroupId)
        .eq("method", "bank_transfer");
      if (paymentLinkError) {
        const missingTransferColumns = isMissingColumnError(paymentLinkError.message, "transfer_verification_id") || isMissingColumnError(paymentLinkError.message, "transfer_override_approval_id");
        const missingRequestGroup = isMissingColumnError(paymentLinkError.message, "request_group_id");
        if (!missingTransferColumns && !missingRequestGroup) {
          const response = fail("payment_transfer_link_failed", paymentLinkError.message, 500);
          response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
          return response;
        }
      }
    }
    if (hasBankTransfer && usedQrOnlyTransfer && !(opticalTenderPilot&&duplicatePaymentReplay)) {
      void appendAuditLog({ tenantId: auth.tenantId!, branchId: auth.branchId!, actorUserId: auth.userId, actorRole: auth.branchRole ?? auth.platformRole, action: "transfer_payment_qr_only_settled", targetTable: "orders", targetId: body.order_id, metadata: { order_id: body.order_id, order_type: paymentOrder.order_type, external_order_code: paymentOrder.external_order_code } });
    }

    const printJobsQueued = 0;
    const printWarning: string | null = null;
    console.info("[pos-payment] payment_saved", { order_id: body.order_id, request_group_id: requestGroupId, payment_method: paymentMethod });

    if (!duplicatePaymentReplay) {
      // Start the read-only print preflight immediately after the payment has been persisted.
      // The promise is consumed inside `after()`, so payment response latency stays decoupled
      // while the receipt queue no longer waits for these independent reads to start.
      const deferredPrintPreflight = Promise.all([
      prepareRoutedSalesReceiptContext({auth,runtimeDeviceCode:scope.session.device_code,sellerName:scope.user.full_name??null,languageCode:receiptLanguage,session:scope.session}).then(context=>({context,error:null}),error=>({context:null,error})),
      supabase
        .from("print_jobs")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", auth.branchId!)
        .in("status", ["pending", "printing", "retrying"]),
      supabase
        .from("orders")
        .select("id,order_no,total_amount,discount_amount,notes,customer_name,table_id,payment_completed_at")
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", auth.branchId!)
        .eq("id", body.order_id)
        .single(),
      supabase
        .from("order_items")
        .select("name,quantity,unit_price,line_total,notes,products(name)")
        .eq("tenant_id", auth.tenantId!)
        .eq("branch_id", auth.branchId!)
        .eq("order_id", body.order_id)
    ]);

      // Begin the committed receipt task now, not after the response has been sent.
      // after() owns its lifetime so the payment response need not wait for printing.
      const committedPrintTask = (async () => {
      let skipPrintEnqueue = false;
      try {
        const [preparedReceipt, printQueueResult, orderResult, itemResult] = await deferredPrintPreflight;
        const { count: printQueueDepth, error: printQueueDepthError } = printQueueResult;
        if (printQueueDepthError) throw new Error(`print_queue_depth_query_failed: ${printQueueDepthError.message}`);
        if ((printQueueDepth ?? 0) >= POS_GUARDS.printQueueHardLimit) {
          const warning = `print_queue_overloaded (${printQueueDepth}/${POS_GUARDS.printQueueHardLimit})`;
          skipPrintEnqueue = true;
          appendPosDeadLetter({ auth, channel: "print", targetTable: "print_jobs", targetId: body.order_id, reason: "print_queue_overloaded", metadata: { queue_depth: printQueueDepth ?? 0, queue_limit: POS_GUARDS.printQueueHardLimit, detail: warning, deferred: true } });
        }
        if (!skipPrintEnqueue) {
          const queueDrawer = async () => {
            if (!hasCash) return;
                try {
                  const drawerJob = await openCashDrawerController(auth, {
                    triggerSource: "cash_payment",
                    reason: "cash_payment",
                    orderId: body.order_id,
                    sessionId: scope.session.id,
                    shiftId: scope.session.shift_id,
                    posDeviceId: scope.session.device_id,
                    metadata: {
                      device_code: scope.session.device_code ?? null,
                      request_group_id: requestGroupId,
                      payment_method: paymentMethod
                    }
                  });
                  console.info("[pos-payment] cash_drawer_queued", { order_id: body.order_id, request_group_id: requestGroupId, job_id: drawerJob.job.id });
                } catch (drawerError) {
                  appendPosDeadLetter({ auth, channel: "print", targetTable: "cash_drawer_events", targetId: body.order_id, reason: "cash_drawer_auto_open_failed", metadata: { detail: drawerError instanceof Error ? drawerError.message : "cash_drawer_auto_open_failed", deferred: true } });
                }
          };

          const receiptTask = (async () => {
            if(!preparedReceipt.context)throw preparedReceipt.error??new Error("receipt_preflight_failed");
            const { data: orderRow, error: orderError } = orderResult;
            const { data: rawItemRows, error: itemError } = itemResult;
            if (orderError) throw new Error(orderError.message);
            if (itemError) throw new Error(itemError.message);
            if (!orderRow) throw new Error("receipt_order_not_found");
            const itemRows = filterBillingDocumentItems(rawItemRows ?? [], { tenantCode: scope.tenant?.code, tenantMetadata: scope.tenant?.metadata }, (row) => row.unit_price);

            const receiptJobs = await queueRoutedSalesReceipt({
              auth,
              runtimeDeviceCode: scope.session.device_code,
              order: { id: orderRow.id, order_no: orderRow.order_no, total_amount: Number(orderRow.total_amount), discount_amount: Number(orderRow.discount_amount ?? 0), notes: orderRow.notes,paid_at_iso:orderRow.payment_completed_at, cash_received: receivedAmount, change_amount: receiptChangeAmount },
              items: (itemRows ?? []).map((row) => ({ product_name: String(row.name?.trim() || (row.products as { name?: string } | null)?.name || "Item"), quantity: Number(row.quantity), unit_price: Number(row.unit_price), line_total: Number(row.line_total), note: row.notes })),
              paymentMethod,
              sellerName: scope.user.full_name ?? null,
              languageCode: receiptLanguage,
              preparedContext: preparedReceipt.context
            });
            console.info("[pos-payment] receipt_print_queued", { order_id: body.order_id, request_group_id: requestGroupId, print_jobs_queued: receiptJobs.length });

            // Payment completion must never dispatch or reprint kitchen tickets.
            // Kitchen item dispatch/recovery is handled when the order is created or changed in /api/pos/sales.
          })().catch((printError) => {
            const warning = printError instanceof Error ? printError.message : "print_queue_failed";
            appendPosDeadLetter({ auth, channel: "print", targetTable: "print_jobs", targetId: body.order_id, reason: "print_queue_failed", metadata: { detail: warning, runtime_device_code: scope.session.device_code, deferred: true } });
          });

          // Retain the original ordering for non-CORE routes. A failure in either
          // independent task must not suppress the other authorized command.
          if(preparedReceipt.context?.windowsCore && !preparedReceipt.context.rwThermal){
            // The authenticated CORE Windows path already serializes physical jobs
            // and gives drawer commands queue priority. Do not hold drawer enqueue
            // behind HTML receipt preparation; both tasks follow committed payment.
            await Promise.all([receiptTask,queueDrawer()]);
          }else{
            await receiptTask;
            await queueDrawer();
          }
        }
      } catch (printError) {
        const warning = printError instanceof Error ? printError.message : "print_queue_failed";
        appendPosDeadLetter({ auth, channel: "print", targetTable: "print_jobs", targetId: body.order_id, reason: "print_queue_failed", metadata: { detail: warning, runtime_device_code: scope.session.device_code, deferred: true } });
      }
      })();
      after(async () => { await committedPrintTask; });
    } else {
      console.info("[pos-payment] duplicate_payment_replay", { order_id: body.order_id, request_group_id: requestGroupId, payment_method: paymentMethod });
    }

    let tableCleanupOk = true;
    let tableCleanupWarning: string | null = null;

    if (paymentOrder.table_id) {
      const tableId = paymentOrder.table_id;
      const activeTableBillStatuses = ["open", "ordering", "pending_payment"];

      const cleanupPaidTable = async () => {
        const closedAt = new Date().toISOString();
        const closeByOrder = (includeClosedBy: boolean) => {
          const values = includeClosedBy
            ? { status: "closed", closed_by: auth.userId, closed_at: closedAt }
            : { status: "closed", closed_at: closedAt };
          return supabase
            .from("table_bill_sessions")
            .update(values)
            .eq("tenant_id", auth.tenantId!)
            .eq("branch_id", auth.branchId!)
            .eq("table_id", tableId)
            .eq("order_id", body.order_id)
            .in("status", activeTableBillStatuses)
            .select("id");
        };

        let sessionCloseResult = await closeByOrder(true);
        if (sessionCloseResult.error && isMissingColumnError(sessionCloseResult.error.message, "closed_by")) {
          sessionCloseResult = await closeByOrder(false);
        }
        if (sessionCloseResult.error) {
          return { ok: false as const, warning: `table_session_close_failed:${sessionCloseResult.error.message}` };
        }

        let { data: activeSessions, error: activeSessionError } = await supabase
          .from("table_bill_sessions")
          .select("id,order_id,status")
          .eq("tenant_id", auth.tenantId!)
          .eq("branch_id", auth.branchId!)
          .eq("table_id", tableId)
          .in("status", activeTableBillStatuses)
          .order("opened_at", { ascending: false })
          .limit(2);
        if (activeSessionError) {
          return { ok: false as const, warning: `table_session_verify_failed:${activeSessionError.message}` };
        }

        if ((activeSessions ?? []).length > 0) {
          const activeSession = activeSessions?.[0];
          const sessionOrderId = activeSession?.order_id ? String(activeSession.order_id) : null;
          const safeFallback = activeSessions?.length === 1 && (!sessionOrderId || sessionOrderId === body.order_id);
          if (!activeSession?.id || !safeFallback) {
            return { ok: false as const, warning: "table_session_conflict_after_payment" };
          }

          const closeById = (includeClosedBy: boolean) => {
            const values = includeClosedBy
              ? { status: "closed", closed_by: auth.userId, closed_at: closedAt }
              : { status: "closed", closed_at: closedAt };
            return supabase
              .from("table_bill_sessions")
              .update(values)
              .eq("tenant_id", auth.tenantId!)
              .eq("branch_id", auth.branchId!)
              .eq("id", activeSession.id)
              .in("status", activeTableBillStatuses)
              .select("id");
          };

          let fallbackCloseResult = await closeById(true);
          if (fallbackCloseResult.error && isMissingColumnError(fallbackCloseResult.error.message, "closed_by")) {
            fallbackCloseResult = await closeById(false);
          }
          if (fallbackCloseResult.error) {
            return { ok: false as const, warning: `table_session_fallback_close_failed:${fallbackCloseResult.error.message}` };
          }
        }

        const remainingResult = await supabase
          .from("table_bill_sessions")
          .select("id")
          .eq("tenant_id", auth.tenantId!)
          .eq("branch_id", auth.branchId!)
          .eq("table_id", tableId)
          .in("status", activeTableBillStatuses)
          .limit(1);
        if (remainingResult.error) {
          return { ok: false as const, warning: `table_session_final_verify_failed:${remainingResult.error.message}` };
        }
        if ((remainingResult.data ?? []).length > 0) {
          return { ok: false as const, warning: "table_session_still_active_after_payment" };
        }

        const { error: qrExpireError } = await supabase
          .from("table_qr_sessions")
          .update({ status: "expired" })
          .eq("tenant_id", auth.tenantId!)
          .eq("branch_id", auth.branchId!)
          .eq("table_id", tableId)
          .eq("status", "active");
        if (qrExpireError) {
          return { ok: false as const, warning: `table_qr_expire_failed:${qrExpireError.message}` };
        }
        const { data: releasedTable, error: tableReleaseError } = await supabase
          .from("dining_tables")
          .update({ status: "available" })
          .eq("tenant_id", auth.tenantId!)
          .eq("branch_id", auth.branchId!)
          .eq("id", tableId)
          .select("id,status")
          .maybeSingle<{ id: string; status: string }>();
        if (tableReleaseError) {
          return { ok: false as const, warning: `table_release_failed:${tableReleaseError.message}` };
        }
        if (!releasedTable || releasedTable.status !== "available") {
          return { ok: false as const, warning: "table_release_not_confirmed" };
        }
        return { ok: true as const, warning: null };
      };

      let cleanupResult = await cleanupPaidTable();
      if (!cleanupResult.ok) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        cleanupResult = await cleanupPaidTable();
      }
      tableCleanupOk = cleanupResult.ok;
      tableCleanupWarning = cleanupResult.warning;

      if (tableCleanupOk) {
        console.info("[pos-payment] table_cleanup_completed", { order_id: body.order_id, table_id: tableId, request_group_id: requestGroupId });
      } else {
        console.error("[pos-payment] table_cleanup_incomplete", {
          order_id: body.order_id,
          table_id: tableId,
          request_group_id: requestGroupId,
          warning: tableCleanupWarning
        });
        void appendAuditLog({
          tenantId: auth.tenantId!,
          branchId: auth.branchId!,
          actorUserId: auth.userId,
          actorRole: auth.branchRole ?? auth.platformRole,
          action: "pos_payment.table_cleanup_incomplete",
          targetTable: "orders",
          targetId: body.order_id,
          metadata: { table_id: tableId, request_group_id: requestGroupId, warning: tableCleanupWarning }
        }).catch(() => undefined);
      }
    }

    const response = ok({ ...txResult.data, request_group_id: requestGroupId, cash_received: receivedAmount, change_amount: receiptChangeAmount, print_jobs_queued: printJobsQueued, print_warning: printWarning, print_jobs_deferred: true, table_cleanup_ok: tableCleanupOk, table_cleanup_warning: tableCleanupWarning });
    invalidatePosScopeRuntimeCaches({ tenantId: auth.tenantId!, branchId: auth.branchId! });
    invalidatePosSalesListCacheForScope({ tenantId: auth.tenantId!, branchId: auth.branchId! });
    response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
    return response;
  } catch (error) {
    const response = fail("pos_payment_failed", error instanceof Error ? error.message : "Unknown error", 400);
    response.headers.set("x-pos-payments-ms", String(Date.now() - startedAt));
    return response;
  }
}
