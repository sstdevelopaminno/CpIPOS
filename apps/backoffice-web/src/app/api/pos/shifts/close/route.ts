import { NextResponse } from "next/server";
import { appendAuditLog } from "@/lib/audit-log";
import { clearShiftOpenBills, getShiftOpenBillBlockers, ShiftOpenBillsBlockedError, type ShiftOpenBillBlocker } from "@/lib/pos-shift-open-bills";
import { resolveShiftCycle } from "@/lib/pos-shift-schedule";
import { resolveOpticalDailyShift } from "@/lib/pos-optical-daily-shift";
import { reconcileOpticalRetailShift } from "@/lib/optical-shift-retail-reconciliation";
import { getOpticalShiftUiPolicy } from "@/lib/server/optical-shift-ui-policy";
import {
  PosGuardError,
  getTenantBranchScopeFromSession,
  requireActiveShift,
  requirePermission,
  requirePosSessionForShiftClose,
  withPosSessionCookie
} from "@/lib/pos-session-guard";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { calculateShiftSalesSummary, shiftCompletedOrderIds } from "@/lib/pos-shift-sales-summary";
import { getRecyclingShiftReconciliation, type RecyclingShiftSettlement } from "@/lib/server/recycling-shift-reconciliation";
import { isAuthorizedRecyclingTenant } from "@/lib/server/recycling-pos-service";

import { collectPagedShiftRows, collectShiftRowsForIds } from "@/lib/pos-shift-query-pagination";

function isMissingSessionShiftColumnError(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  const message = String(error.message ?? "").toLowerCase();
  if (message.includes("pos_sessions.shift_id") || message.includes("column shift_id")) return true;
  return message.includes("could not find the 'shift_id' column");
}

function isMissingColumnError(error: { code?: string | null; message?: string | null } | null | undefined, column: string) {
  if (!error) return false;
  const code = String(error.code ?? "");
  const message = String(error.message ?? "").toLowerCase();
  return code === "42703" || message.includes(`column "${column}"`) || message.includes(`.${column}`) || message.includes("does not exist");
}

function toNumber(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

function getBangkokDayEndUtc(dateLike: string) {
  const parsed = new Date(dateLike);
  if (Number.isNaN(parsed.valueOf())) return null;
  const shifted = new Date(parsed.getTime() + BANGKOK_UTC_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();
  return new Date(Date.UTC(year, month, day, 23, 59, 59, 999) - BANGKOK_UTC_OFFSET_MS);
}

function isWithinWindow(createdAt: string | null | undefined, openedAt: string, endAt: Date) {
  if (!createdAt) return true;
  const created = new Date(createdAt);
  const opened = new Date(openedAt);
  if (Number.isNaN(created.valueOf()) || Number.isNaN(opened.valueOf())) return true;
  return created.getTime() >= opened.getTime() && created.getTime() <= endAt.getTime();
}

function shiftRequiresManagerApproval(openedAt: string, opticalAutoCloseAt?: Date | null) {
  const cycle = opticalAutoCloseAt ? {autoCloseAt:opticalAutoCloseAt}:resolveShiftCycle(openedAt);
  if (!cycle) return false;
  return Date.now() >= cycle.autoCloseAt.getTime();
}

async function createSelfShiftCloseApproval(args: {
  tenantId: string;
  branchId: string;
  shiftId: string;
  userId: string;
  role: string;
  quickClose: boolean;
}) {
  if (args.role !== "owner" && args.role !== "manager") return null;

  const supabase = getSupabaseServiceClient();
  const { data, error } = await supabase
    .from("manager_pin_approvals")
    .insert({
      tenant_id: args.tenantId,
      branch_id: args.branchId,
      action: "shift_close_override",
      requested_by: args.userId,
      approved_by: args.userId,
      target_table: "shifts",
      target_id: args.shiftId,
      note: args.quickClose ? "POS quick close by current manager/owner session." : "POS close by current manager/owner session."
    })
    .select("id")
    .single<{ id: string }>();

  if (error) {
    throw new Error(error.message);
  }

  return data?.id ?? null;
}


type OpenTableBillSession = {
  id: string;
  table_id: string | null;
  order_id: string | null;
  status: string;
};

function formatOpenBillBlocker(blocker: ShiftOpenBillBlocker) {
  const order = blocker.order_no ?? blocker.order_id ?? "unknown order";
  const table = blocker.table_code ?? blocker.table_id ?? "unknown table";
  const total = blocker.total === null || blocker.total === undefined ? null : ` total ${blocker.total}`;
  return `${order} / table ${table} / ${blocker.status}${total ?? ""}`;
}

function openBillsBlockedResponse(args: { count: number; blockers: ShiftOpenBillBlocker[]; source: string }) {
  const sample = args.blockers.slice(0, 5).map(formatOpenBillBlocker).join(", ");
  const message = `Please pay or explicitly cancel ${args.count} open dine-in bill(s) before closing shift${sample ? `: ${sample}` : ""}.`;
  console.warn("[pos-shifts-close] clear_open_bills_blocked", {
    source: args.source,
    count: args.count,
    blockers: args.blockers.slice(0, 5).map((blocker) => ({
      order_id: blocker.order_id,
      order_no: blocker.order_no,
      table_id: blocker.table_id,
      table_code: blocker.table_code,
      status: blocker.status,
      total: blocker.total
    }))
  });
  return NextResponse.json(
    {
      data: null,
      error: {
        code: "shift_has_open_bills",
        message,
        count: args.count,
        blockers: args.blockers
      }
    },
    { status: 409 }
  );
}

async function getOpenTableBillSessionBlockers(args: { tenantId: string; branchId: string }) {
  const supabase = getSupabaseServiceClient();
  const sessionsResult = await supabase
    .from("table_bill_sessions")
    .select("id,table_id,order_id,status", { count: "exact" })
    .eq("tenant_id", args.tenantId)
    .eq("branch_id", args.branchId)
    .in("status", ["open", "ordering", "pending_payment"])
    .order("opened_at", { ascending: true })
    .limit(5);

  if (sessionsResult.error) {
    return { error: sessionsResult.error, count: 0, blockers: [] as ShiftOpenBillBlocker[] };
  }

  const sessions = (sessionsResult.data ?? []) as OpenTableBillSession[];
  const tableIds = Array.from(new Set(sessions.map((session) => session.table_id).filter((tableId): tableId is string => Boolean(tableId))));
  const tableCodes = new Map<string, string | null>();
  if (tableIds.length > 0) {
    const tablesResult = await supabase
      .from("dining_tables")
      .select("id,table_code")
      .eq("tenant_id", args.tenantId)
      .eq("branch_id", args.branchId)
      .in("id", tableIds);
    if (!tablesResult.error) {
      for (const table of (tablesResult.data ?? []) as Array<{ id: string; table_code: string | null }>) {
        tableCodes.set(table.id, table.table_code);
      }
    }
  }

  return {
    error: null,
    count: sessionsResult.count ?? sessions.length,
    blockers: sessions.map((session) => ({
      order_id: session.order_id,
      order_no: null,
      table_id: session.table_id,
      table_code: session.table_id ? tableCodes.get(session.table_id) ?? null : null,
      status: session.status,
      total: null
    }))
  };
}
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as {
      closing_cash?: number | string | null;
      quick_close?: boolean | null;
      clear_open_bills?: boolean | null;
      manager_pin?: string | null;
      business_mode?: string | null;
      shift_id?: string | null;
    } | null;
    const quickClose = body?.quick_close === true;
    const shouldClearOpenBills = body?.clear_open_bills === true;
    const scope = await requirePosSessionForShiftClose();
    requirePermission(scope, "shift:close");
    const { shift } = await requireActiveShift(scope);
    const isStaffRole = scope.session.role !== "owner" && scope.session.role !== "manager" && scope.session.role !== "accountant";

    const sessionScope = getTenantBranchScopeFromSession(scope);
    const supabase = getSupabaseServiceClient();
    // The persisted shift identity is authoritative. Legacy POS's timed
    // continue/quick-close request must never close a Recycling day shift,
    // including zero-transaction shifts where the ledger RPC returns null.
    const identity = await supabase.from("shifts").select("metadata,opening_cash")
      .eq("id", shift.id).eq("tenant_id", sessionScope.tenantId)
      .eq("branch_id", sessionScope.branchId).eq("status", "open").maybeSingle();
    if (identity.error || !identity.data) {
      return NextResponse.json({data:null,error:{code:"shift_mode_lookup_failed",
        message:"ไม่สามารถยืนยันประเภทกะก่อนปิดได้ กรุณาตรวจสอบอีกครั้ง"}},{status:503});
    }
    const shiftMetadata = identity.data.metadata && typeof identity.data.metadata === "object" &&
      !Array.isArray(identity.data.metadata)
      ? identity.data.metadata as Record<string,unknown> : {};
    const recyclingShiftMode = shiftMetadata.business_shift_mode === "recycling_daily";
    const explicitRecyclingClose = body?.business_mode === "recycling";
    // A previously opened generic POS shift must remain immutable from the
    // native 13:00/18:00 rollover while the tenant runs CUSTOM Recycling.
    // It requires a separate, audited manager reconciliation, not quick-close.
    if (!explicitRecyclingClose && await isAuthorizedRecyclingTenant(sessionScope.tenantId)) {
      return NextResponse.json({data:null,error:{code:"recycling_general_shift_disabled",
        message:"ร้าน Recycling ไม่สามารถใช้คำสั่งปิด/ต่อกะ POS ทั่วไป ต้องตรวจสอบกะค้างกับผู้จัดการหรือ IT"}},{status:409});
    }
    if (recyclingShiftMode && (!explicitRecyclingClose || body?.shift_id !== shift.id ||
        quickClose || shouldClearOpenBills)) {
      return NextResponse.json({data:null,error:{code:"recycling_shift_requires_explicit_close",
        message:"กะ Recycling ห้ามปิดหรือต่อกะผ่านระบบหลัก ต้องยืนยันจากเมนูเปิด/ปิดกะ Recycling เท่านั้น"}},{status:409});
    }
    if (explicitRecyclingClose && !recyclingShiftMode) {
      return NextResponse.json({data:null,error:{code:"recycling_shift_mode_conflict",
        message:"กะที่เปิดอยู่เป็นกะ POS ทั่วไป ห้ามปิดจากเมนู Recycling"}},{status:409});
    }
    if (recyclingShiftMode && (body?.closing_cash === undefined ||
        body.closing_cash === null || body.closing_cash === "")) {
      return NextResponse.json({data:null,error:{code:"recycling_shift_cash_count_required",
        message:"ต้องตรวจนับและยืนยันเงินสดจริงก่อนปิดกะ Recycling"}},{status:409});
    }
    const opticalPolicy=await getOpticalShiftUiPolicy(sessionScope.tenantId);
    const opticalDay=opticalPolicy.enabled&&opticalPolicy.country&&opticalPolicy.timeZone
      ? resolveOpticalDailyShift({
          openedAt:shift.opened_at,country:opticalPolicy.country,
          approvedTimeZone:opticalPolicy.timeZone
        }):null;
    if(opticalPolicy.enabled && !opticalDay) {
      return NextResponse.json({data:null,error:{code:"optical_shift_timezone_required",message:"The store needs an approved timezone before closing the daily Optical shift."}},{status:409});
    }
    const overdueAutoClose=opticalPolicy.enabled && !opticalDay
      ? false : shiftRequiresManagerApproval(shift.opened_at,opticalDay?.autoCloseAt);
    if (isStaffRole && shift.opened_by !== scope.session.user_id) {
      return NextResponse.json(
        { data: null, error: { code: "shift_close_forbidden", message: "Staff can close only their own shift." } },
        { status: 403 }
      );
    }
    const closingCashRaw = body?.closing_cash;
    const closingCash =
      closingCashRaw === undefined || closingCashRaw === null || closingCashRaw === ""
        ? null
        : Number(closingCashRaw);
    if (closingCash !== null && (!Number.isFinite(closingCash) || closingCash < 0)) {
      return NextResponse.json(
        { data: null, error: { code: "invalid_closing_cash", message: "closing_cash must be zero or positive." } },
        { status: 422 }
      );
    }

    // Optical ready-stock checkout uses the internal takeaway order type.
    // The shared dine-in-only blocker cannot see these queued sales.
    const opticalDailyShift = opticalPolicy.enabled && shiftMetadata.business_shift_mode === "optical_daily";
    if (opticalDailyShift) {
      if (closingCash === null) {
        return NextResponse.json({data:null,error:{code:"optical_manual_shift_close_required",
          message:"An Optical shift requires a cashier-confirmed closing cash amount."}},{status:409});
      }
      const pending = await supabase.from("orders")
        .select("id,order_no,status,table_id,total_amount,grand_total", {count:"exact"})
        .eq("tenant_id",sessionScope.tenantId).eq("branch_id",sessionScope.branchId)
        .eq("shift_id",shift.id).not("status","in","(completed,cancelled)")
        .order("created_at",{ascending:true}).limit(5);
      if(pending.error) {
        return NextResponse.json({data:null,error:{code:"optical_shift_pending_orders_unavailable",
          message:"Cannot verify pending Optical sales. Retry or contact IT."}},{status:503});
      }
      const blockers:ShiftOpenBillBlocker[]=(pending.data??[]).map(order=>({
        order_id:order.id,order_no:order.order_no,table_id:order.table_id,table_code:null,
        status:order.status,total:order.grand_total??order.total_amount??null
      }));
      const count=pending.count??blockers.length;
      if(count>0) {
        return NextResponse.json({data:null,error:{code:"shift_has_open_bills",count,blockers,
          message:"Optical sales are pending. Verify payment or explicitly cancel the order before closing the shift."}},{status:409});
      }
    }

    // Never run restaurant table cleanup for an authorized Optical daily shift.
    if (shouldClearOpenBills && !opticalDailyShift) {
      try {
        await clearShiftOpenBills({
          tenantId: sessionScope.tenantId,
          branchId: sessionScope.branchId,
          shiftId: shift.id,
          userId: sessionScope.userId,
          role: sessionScope.role,
          posSessionId: scope.session.id
        });
      } catch (clearError) {
        if (clearError instanceof ShiftOpenBillsBlockedError) {
          return openBillsBlockedResponse({ count: clearError.count, blockers: clearError.blockers, source: clearError.blockerCode });
        }
        return NextResponse.json(
          {
            data: null,
            error: {
              code: "shift_clear_open_bills_failed",
              message: clearError instanceof Error ? clearError.message : "Unable to clear open bills."
            }
          },
          { status: 500 }
        );
      }
    }

    const openBills = await getShiftOpenBillBlockers({
      tenantId: sessionScope.tenantId,
      branchId: sessionScope.branchId,
      shiftId: shift.id,
      limit: 5
    });
    if (openBills.count > 0) {
      return openBillsBlockedResponse({ count: openBills.count, blockers: openBills.blockers, source: "shift_close_precheck" });
    }

    const openTableSessions = await getOpenTableBillSessionBlockers({
      tenantId: sessionScope.tenantId,
      branchId: sessionScope.branchId
    });
    if (openTableSessions.error) {
      return NextResponse.json(
        { data: null, error: { code: "shift_open_tables_query_failed", message: openTableSessions.error.message } },
        { status: 500 }
      );
    }
    if ((openTableSessions.count ?? 0) > 0) {
      return openBillsBlockedResponse({ count: openTableSessions.count, blockers: openTableSessions.blockers, source: "table_session_precheck" });
    }

    // Optical work orders/deposits require a verified cash count until the
    // server-side automatic reconciliation worker has passed QA.
    if(opticalPolicy.enabled && !opticalPolicy.automaticClosureReady && closingCash===null) {
      return NextResponse.json(
        {data:null,error:{code:"optical_manual_shift_close_required",
          message:"An Optical shift requires a cashier-confirmed closing cash amount."}},
        {status:409}
      );
    }
    // Optical CUSTOM cash and deposits are a separate ledger, not restaurant
    // ingredient/sales totals. Preflight before writing CLOSED to avoid a
    // partially closed shift if financial data is missing or ambiguous.
    let opticalRetailCash=0;
    let opticalRetailTransfer=0;
    let opticalCashReceived=0;
    let opticalTransferReceived=0;
    let opticalExpectedCash:number|null=null;
    let priorShiftMetadata:Record<string,unknown>={};
    if(opticalPolicy.enabled){
      const [shiftSource,ledger,legacyOrders]=await Promise.all([
        supabase.from("shifts").select("opening_cash,metadata")
          .eq("id",shift.id).eq("tenant_id",sessionScope.tenantId)
          .eq("branch_id",sessionScope.branchId).eq("status","open").maybeSingle(),
        collectPagedShiftRows((from,to)=>supabase.from("optical_payment_ledger")
          .select("id,work_order_id,amount,method,currency_code,received_at,verified_by,reference_no")
          .eq("tenant_id",sessionScope.tenantId).eq("branch_id",sessionScope.branchId)
          .eq("shift_id",shift.id).order("id").range(from,to)),
        collectPagedShiftRows((from,to)=>supabase.from("orders")
          .select("id,status,created_at,payment_completed_at,total_amount,grand_total,paid_total,metadata")
          .eq("tenant_id",sessionScope.tenantId).eq("branch_id",sessionScope.branchId)
          .eq("shift_id",shift.id).order("id").range(from,to))
      ]);
      if(shiftSource.error||!shiftSource.data||ledger.error||legacyOrders.error)
        return NextResponse.json({data:null,error:{code:"optical_shift_reconciliation_unavailable",
          message:"Cannot verify the Optical shift ledger; retry or contact IT."}},{status:503});
      priorShiftMetadata=(shiftSource.data.metadata??{}) as Record<string,unknown>;
      if(!opticalDailyShift || priorShiftMetadata.business_shift_mode!=="optical_daily" ||
        !opticalDay || !opticalPolicy.currency ||
        priorShiftMetadata.optical_currency!==opticalPolicy.currency ||
        priorShiftMetadata.optical_timezone!==opticalPolicy.timeZone)
        return NextResponse.json({data:null,error:{code:"optical_shift_legacy_review_required",
          message:"This shift's Optical identity or currency requires IT review."}},{status:409});
      if(process.env.OPTICAL_ATOMIC_SETTLEMENT_V1_ENABLED!=="true")
        return NextResponse.json({data:null,error:{code:"optical_settlement_not_released",message:"Optical settlement is not released."}},{status:409});
      const retailOrders=legacyOrders.data??[];
      // Even a zero-order preflight can race a newly created retail order.
      // Every authorized Optical daily close requires the installed atomic fence.
      const readiness=await supabase.rpc("optical_atomic_settlement_ready_v1");
      if(readiness.error||readiness.data!==true)
        return NextResponse.json({data:null,error:{code:"optical_mixed_sales_reconciliation_required",
          message:"Optical atomic settlement is not installed or verified. Contact IT before closing this shift."}},{status:409});
      const retailPayments=await collectShiftRowsForIds(retailOrders.map(o=>o.id),(batch,from,to)=>
        supabase.from("payments").select("order_id,method,amount,status,created_at,received_at,shift_id,metadata")
          .eq("tenant_id",sessionScope.tenantId).eq("branch_id",sessionScope.branchId)
          .in("order_id",batch).order("id").range(from,to));
      if(retailPayments.error)
        return NextResponse.json({data:null,error:{code:"optical_shift_reconciliation_unavailable",
          message:"Cannot verify Optical retail payments; retry or contact IT."}},{status:503});
      const retail=reconcileOpticalRetailShift({orders:retailOrders,payments:retailPayments.data??[],
        shiftId:shift.id,currency:opticalPolicy.currency,openedAt:shift.opened_at,cutoffAt:opticalDay.cutoffAt});
      if(!retail.ok)
        return NextResponse.json({data:null,error:{code:"optical_mixed_sales_reconciliation_required",
          message:"Optical retail payments require reconciliation: "+retail.reason}},{status:409});
      opticalRetailCash=retail.cash;
      opticalRetailTransfer=retail.transfer;
      const workIds=[...new Set((ledger.data??[]).map(row=>row.work_order_id))];
      const workOrders=await collectShiftRowsForIds(workIds,(batch,from,to)=>
        supabase.from("optical_work_orders").select("id,currency_code")
          .eq("tenant_id",sessionScope.tenantId).eq("branch_id",sessionScope.branchId)
          .in("id",batch).order("id").range(from,to));
      if(workOrders.error)
        return NextResponse.json({data:null,error:{code:"optical_shift_reconciliation_unavailable",
          message:"Cannot verify Optical work orders; retry or contact IT."}},{status:503});
      const verifiedWorkIds=new Set((workOrders.data??[]).filter(w=>w.currency_code===opticalPolicy.currency).map(w=>w.id));
      for(const row of ledger.data??[]){
        const amount=Number(row.amount);
        const received=Date.parse(String(row.received_at));
        if(!verifiedWorkIds.has(row.work_order_id)||!Number.isFinite(amount)||amount<=0||!Number.isFinite(received)||
          received<Date.parse(shift.opened_at)||
          (opticalDay && received>=opticalDay.cutoffAt.getTime())||
          row.currency_code!==opticalPolicy.currency ||
          (row.method!=="cash"&&row.method!=="bank_transfer") ||
          (row.method==="bank_transfer"&&(!row.verified_by||!row.reference_no)))
          return NextResponse.json({data:null,error:{code:"optical_shift_ledger_needs_review",
            message:"Optical ledger has a late, unmatched or unverified payment. Contact IT for reconciliation."}},{status:409});
        if(row.method==="cash")opticalCashReceived+=amount;
        else opticalTransferReceived+=amount;
      }
      const openingCash=Number(shiftSource.data.opening_cash);
      if(shiftSource.data.opening_cash===null||!Number.isFinite(openingCash)||openingCash<0)
        return NextResponse.json({data:null,error:{code:"optical_shift_opening_cash_invalid",
          message:"Opening cash must be reconciled before shift close."}},{status:409});
      opticalExpectedCash=Number((openingCash+opticalRetailCash+opticalCashReceived).toFixed(2));
    }
    // Preserve the original business_shift_mode and branch/day metadata on a
    // manual Recycling close. Previously only Optical retained shift metadata,
    // so the Recycling close slip lost its business-mode identity.
    if (!opticalPolicy.enabled && recyclingShiftMode) {
      priorShiftMetadata = shiftMetadata;
    }
        let recyclingShift:RecyclingShiftSettlement|null=null;
    try {
      recyclingShift=await getRecyclingShiftReconciliation({
        tenantId:sessionScope.tenantId,branchId:sessionScope.branchId,shiftId:shift.id
      });
    } catch(error) {
      const code=error instanceof Error ? error.message : "recycling_shift_reconciliation_unavailable";
      return NextResponse.json({data:null,error:{code,
        message:"Unable to safely reconcile Recycling cash purchases and outgoing sales before closing this shift. Contact IT."}},{status:503});
    }
    if(recyclingShift&&opticalPolicy.enabled) {
      return NextResponse.json({data:null,error:{code:"recycling_optical_mixed_shift_forbidden",
        message:"Optical and Recycling ledgers cannot share a cash shift."}},{status:409});
    }
    if(recyclingShift&&closingCash===null) {
      return NextResponse.json({data:null,error:{code:"recycling_shift_cash_count_required",
        message:"Count physical cash before closing a Recycling shift; cash payouts reduce the drawer balance."}},{status:409});
    }
    const closedAtIso = new Date().toISOString();
    const closedByDifferentUser = shift.opened_by !== sessionScope.userId;
    const autoCloseWithoutCashCount = overdueAutoClose && closingCash === null;
    const closeReason = autoCloseWithoutCashCount
      ? "system_auto_close_overdue_shift"
      : closedByDifferentUser
        ? "manager_owner_close_for_staff"
        : "self_close";
    const selfApprovalId = await createSelfShiftCloseApproval({
      tenantId: sessionScope.tenantId,
      branchId: sessionScope.branchId,
      shiftId: shift.id,
      userId: sessionScope.userId,
      role: sessionScope.role,
      quickClose
    });

    const verifiedOpeningCash = identity.data.opening_cash === null
      ? null : Number(identity.data.opening_cash);
    if (recyclingShiftMode && verifiedOpeningCash !== null &&
        (!Number.isFinite(verifiedOpeningCash) || verifiedOpeningCash < 0)) {
      return NextResponse.json({data:null,error:{code:"recycling_invalid_opening_cash",
        message:"เงินสดตั้งต้นไม่ถูกต้อง ต้องตรวจสอบก่อนปิดกะ"}},{status:409});
    }
    const initialExpectedCash = autoCloseWithoutCashCount ? null : recyclingShift
      ? recyclingShift.expectedCashMinor/100 : recyclingShiftMode
        ? verifiedOpeningCash : opticalPolicy.enabled ? opticalExpectedCash : closingCash ?? 0;
    const initialActualCash = autoCloseWithoutCashCount ? null : closingCash ?? 0;
    const { data: closedShift, error: closeError } = await supabase
      .from("shifts")
      .update({
        status: "closed",
        closed_by: sessionScope.userId,
        closed_at: closedAtIso,
        closing_cash: closingCash,
        expected_cash: initialExpectedCash,
        actual_cash: initialActualCash,
        close_override_approval_id: selfApprovalId,
        metadata: {
          ...(opticalPolicy.enabled || priorShiftMetadata.business_shift_mode==="recycling_daily" ? priorShiftMetadata : {}),
          ...(typeof shift === "object" ? { closed_via: "pos_session_gate" } : {}),
          ...(recyclingShift ? {
            recycling_buy_count:recyclingShift.buyCount,
            recycling_sell_count:recyclingShift.sellCount,
            recycling_cash_in_minor:recyclingShift.cashInMinor,
            recycling_cash_out_minor:recyclingShift.cashOutMinor,
            recycling_cash_net_minor:recyclingShift.cashNetMinor,
            recycling_transfer_in_minor:recyclingShift.transferInMinor,
            recycling_transfer_out_minor:recyclingShift.transferOutMinor,
            recycling_expected_cash_minor:recyclingShift.expectedCashMinor,
            recycling_cash_count_reconciled:closingCash!==null &&
              Math.abs(Math.round(closingCash*100)-recyclingShift.expectedCashMinor)<=0
          } : {}),
          ...(opticalPolicy.enabled ? {
            optical_retail_cash_received:opticalRetailCash,
            optical_retail_transfer_received:opticalRetailTransfer,
            optical_cash_received:opticalCashReceived,
            optical_transfer_received:opticalTransferReceived,
            optical_expected_cash:opticalExpectedCash,
            optical_cash_count_reconciled:closingCash!==null && Math.abs((closingCash??0)-(opticalExpectedCash??0))<0.005
          }: {}),
          pos_session_id: scope.session.id,
          close_reason: closeReason,
          overdue_auto_close: autoCloseWithoutCashCount,
          system_auto_closed: autoCloseWithoutCashCount,
          closed_after_auto_close_deadline: overdueAutoClose && !autoCloseWithoutCashCount,
          cash_count_required: !autoCloseWithoutCashCount,
          auto_close_uses_sales_total: autoCloseWithoutCashCount,
          manager_approval_required: false,
          manager_approval_removed_reason: overdueAutoClose ? "overdue_shift_can_close_without_manager_pin" : null,
          close_override_approval_id: selfApprovalId,
          self_approved_by_current_session: Boolean(selfApprovalId),
          opened_by_user_id: shift.opened_by,
          closed_by_user_id: sessionScope.userId
        }
      })
      .eq("id", shift.id)
      .eq("tenant_id", sessionScope.tenantId)
      .eq("branch_id", sessionScope.branchId)
      .eq("status", "open")
      .select("id,expected_cash,metadata")
      .maybeSingle();

    if (closeError) {
      const closeMessage = closeError.message.toLowerCase();
      if (closeMessage.includes("override") || closeMessage.includes("unpaid") || closeMessage.includes("mismatch")) {
        return NextResponse.json(
          { data: null, error: { code: "shift_close_blocked", message: closeError.message } },
          { status: 409 }
        );
      }
      return NextResponse.json({ data: null, error: { code: "shift_close_failed", message: closeError.message } }, { status: 500 });
    }

    // A concurrent close can change the status between requireActiveShift and
    // this conditional UPDATE. Never emit another receipt/audit for zero rows.
    if (!closedShift) {
      return NextResponse.json(
        { data: null, error: { code: "shift_already_closed", message: "This shift was already closed by another request." } },
        { status: 409 }
      );
    }
    // The database trigger executed while the shift row lock was held.
    // It is authoritative if a sale arrived between the read-only preflight
    // and status=CLOSED. Never overwrite its recalculated totals afterward.
    if (recyclingShift) {
      const confirmed=(closedShift.metadata??{}) as Record<string,unknown>;
      const readConfirmed=(key:string,fallback:number) => {
        const value=Number(confirmed[key]);
        return Number.isSafeInteger(value)?value:fallback;
      };
      recyclingShift={
        ...recyclingShift,
        buyCount:readConfirmed("recycling_buy_count",recyclingShift.buyCount),
        sellCount:readConfirmed("recycling_sell_count",recyclingShift.sellCount),
        cashInMinor:readConfirmed("recycling_cash_in_minor",recyclingShift.cashInMinor),
        cashOutMinor:readConfirmed("recycling_cash_out_minor",recyclingShift.cashOutMinor),
        cashNetMinor:readConfirmed("recycling_cash_net_minor",recyclingShift.cashNetMinor),
        transferInMinor:readConfirmed("recycling_transfer_in_minor",recyclingShift.transferInMinor),
        transferOutMinor:readConfirmed("recycling_transfer_out_minor",recyclingShift.transferOutMinor),
        expectedCashMinor:readConfirmed("recycling_expected_cash_minor",recyclingShift.expectedCashMinor)
      };
    }

    const sessionShiftClear = await supabase
      .from("pos_sessions")
      .update({ shift_id: null })
      .eq("tenant_id", sessionScope.tenantId)
      .eq("branch_id", sessionScope.branchId)
      .eq("shift_id", shift.id)
      .eq("status", "active");
    if (sessionShiftClear.error && !isMissingSessionShiftColumnError(sessionShiftClear.error)) {
      return NextResponse.json(
        { data: null, error: { code: "session_update_failed", message: sessionShiftClear.error.message } },
        { status: 500 }
      );
    }

    const openingCashLookup = await supabase
      .from("shifts")
      .select("opening_cash")
      .eq("id", shift.id)
      .eq("tenant_id", sessionScope.tenantId)
      .eq("branch_id", sessionScope.branchId)
      .maybeSingle<{ opening_cash: number | null }>();
    if (openingCashLookup.error) {
      return NextResponse.json(
        { data: null, error: { code: "shift_opening_cash_query_failed", message: openingCashLookup.error.message } },
        { status: 500 }
      );
    }
    const openingCashValue = toNumber(openingCashLookup.data?.opening_cash);

    const summaryCutoffAt=opticalDay
      ? new Date(opticalDay.cutoffAt.getTime()-1) :getBangkokDayEndUtc(shift.opened_at);
    const shiftSummaryEndAt =
      summaryCutoffAt && new Date(closedAtIso).getTime() > summaryCutoffAt.getTime()
        ? summaryCutoffAt
        : new Date(closedAtIso);

    const ordersQuery = await collectPagedShiftRows(async (from, to) =>
      supabase
        .from("orders")
        .select("id,shift_id,status,total_amount,grand_total,created_at")
        .eq("tenant_id", sessionScope.tenantId)
        .eq("branch_id", sessionScope.branchId)
        .eq("shift_id", shift.id)
        .order("id", { ascending: true })
        .range(from, to)
    );
    if (ordersQuery.error) {
      return NextResponse.json(
        { data: null, error: { code: "shift_orders_query_failed", message: ordersQuery.error.message } },
        { status: 500 }
      );
    }

    const orders = (ordersQuery.data ?? []) as Array<{
      id: string;
      shift_id: string | null;
      status: string;
      total_amount: number | null;
      grand_total: number | null;
      created_at: string;
    }>;
    // Always resolve payment method amounts by the order's shift binding. Most
    // payment rows have a null payments.shift_id even for completed sales.
    const orderIds = orders.map((order) => order.id);
    const paymentsByOrder = await collectShiftRowsForIds(orderIds, async (batch, from, to) =>
      supabase
        .from("payments")
        .select("order_id,method,amount,created_at,status")
        .eq("tenant_id", sessionScope.tenantId)
        .eq("branch_id", sessionScope.branchId)
        .in("order_id", batch)
        .order("id", { ascending: true })
        .range(from, to)
    );
    if (paymentsByOrder.error) {
      return NextResponse.json(
        { data: null, error: { code: "shift_payments_query_failed", message: paymentsByOrder.error.message } },
        { status: 500 }
      );
    }
    const { order_count: orderCount, cancelled_order_count: cancelledOrderCount,
      sales_total: salesTotal, cash_total: cashTotal, transfer_total: transferTotal } = calculateShiftSalesSummary({
      orders,
      payments: paymentsByOrder.data ?? [],
      openedAt: shift.opened_at,
      endAt: shiftSummaryEndAt
    });

    const finalExpectedCash = autoCloseWithoutCashCount ? null : recyclingShift
      ? recyclingShift.expectedCashMinor/100 : opticalPolicy.enabled
      ? opticalExpectedCash : Number((openingCashValue + cashTotal).toFixed(2));
    const finalActualCash = autoCloseWithoutCashCount ? null : closingCash ?? 0;
    const closeTotalsUpdate = recyclingShift ? {error:null} : await supabase
      .from("shifts")
      .update({
        expected_cash: finalExpectedCash,
        actual_cash: finalActualCash
      })
      .eq("id", shift.id)
      .eq("tenant_id", sessionScope.tenantId)
      .eq("branch_id", sessionScope.branchId);
    if (closeTotalsUpdate.error) {
      return NextResponse.json(
        { data: null, error: { code: "shift_close_totals_update_failed", message: closeTotalsUpdate.error.message } },
        { status: 500 }
      );
    }

    await appendAuditLog({
      tenantId: sessionScope.tenantId,
      branchId: sessionScope.branchId,
      actorUserId: sessionScope.userId,
      actorRole: sessionScope.role as "owner" | "manager" | "staff" | "accountant",
      action: "pos_shift_closed",
      targetTable: "shifts",
      targetId: shift.id,
      metadata: {
        closing_cash: closingCash,
        pos_session_id: scope.session.id,
        close_reason: closeReason,
        quick_close: quickClose,
        overdue_auto_close: autoCloseWithoutCashCount,
        system_auto_closed: autoCloseWithoutCashCount,
        closed_after_auto_close_deadline: overdueAutoClose && !autoCloseWithoutCashCount,
        cash_count_required: !autoCloseWithoutCashCount,
        auto_close_uses_sales_total: autoCloseWithoutCashCount,
        manager_approval_required: false,
        close_override_approval_id: selfApprovalId,
        self_approved_by_current_session: Boolean(selfApprovalId),
        opened_by_user_id: shift.opened_by,
        closed_by_user_id: sessionScope.userId
      }
    });

    // A print failure must not turn a committed shift into a failed mutation.
    const rwPrintStatus = !recyclingShiftMode && !opticalPolicy.enabled ? await (async () => {
      try {
        const { queueRwShiftTransition } = await import("@/lib/printing/routed-print-service");
        return await queueRwShiftTransition({auth:{tenantId:sessionScope.tenantId,branchId:sessionScope.branchId,userId:sessionScope.userId,branchRole:sessionScope.role as "owner"|"manager"|"staff"|"accountant",platformRole:"tenant_user"},shiftId:shift.id,runtimeDeviceCode:scope.session.device_code,session:scope.session,kind:"close",operator:scope.user.full_name,allowMain:true,closeSummary:{order_count:orderCount,cancelled_order_count:cancelledOrderCount,sales_total:salesTotal,cash_total:cashTotal,transfer_total:transferTotal,cutoffAt:shiftSummaryEndAt.toISOString()},completedOrderIds:shiftCompletedOrderIds(orders,shift.opened_at,shiftSummaryEndAt)});
      } catch { return "unknown"; }
    })() : "not_enabled";
    const response = NextResponse.json({
      data: {
        ...(rwPrintStatus !== "not_enabled" ? {rw_shift_print_status:rwPrintStatus} : {}),
        shift_id: shift.id,
        status: "closed",
        closed_at: closedAtIso,
        quick_close: quickClose,
        summary_cutoff_at: shiftSummaryEndAt.toISOString(),
        summary: {
          order_count: orderCount,
          cancelled_order_count: cancelledOrderCount,
          sales_total: salesTotal,
          cash_total: cashTotal,
          transfer_total: transferTotal,
          ...(recyclingShift ? {
            recycling_buy_count:recyclingShift.buyCount,
            recycling_sell_count:recyclingShift.sellCount,
            recycling_cash_in:recyclingShift.cashInMinor/100,
            recycling_cash_out:recyclingShift.cashOutMinor/100,
            recycling_cash_net:recyclingShift.cashNetMinor/100,
            recycling_transfer_in:recyclingShift.transferInMinor/100,
            recycling_transfer_out:recyclingShift.transferOutMinor/100
          } : {})
        },
        receipt: {
          tenant_name: scope.tenant?.name ?? scope.tenant?.code ?? sessionScope.tenantId,
          branch_name: scope.branch?.name ?? scope.branch?.code ?? sessionScope.branchId,
          branch_code: scope.branch?.code ?? null,
          seller_name: scope.user.full_name ?? sessionScope.userId,
          opened_at: shift.opened_at,
          opening_cash: openingCashValue,
          closing_cash: closingCash ?? 0,
          expected_cash: finalExpectedCash,
          actual_cash: finalActualCash,
          auto_closed_without_cash_count: autoCloseWithoutCashCount,
          ...(recyclingShift ? {
            recycling_cash_in:recyclingShift.cashInMinor/100,
            recycling_cash_out:recyclingShift.cashOutMinor/100,
            recycling_cash_net:recyclingShift.cashNetMinor/100,
            recycling_transfer_in:recyclingShift.transferInMinor/100,
            recycling_transfer_out:recyclingShift.transferOutMinor/100
          } : {})
        }
      },
      error: null
    });
    console.info("[pos-shifts-close] close_completed", { shiftId: shift.id, tenantId: sessionScope.tenantId, branchId: sessionScope.branchId });
    return withPosSessionCookie(response, scope.session.id);
  } catch (error) {
    if (error instanceof PosGuardError) {
      return NextResponse.json({ data: null, error: { code: error.code, message: error.message } }, { status: error.status });
    }
    return NextResponse.json(
      { data: null, error: { code: "pos_shift_close_failed", message: error instanceof Error ? error.message : "Unknown error." } },
      { status: 500 }
    );
  }
}
