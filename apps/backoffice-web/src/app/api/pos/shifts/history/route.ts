import { PosGuardError, requirePermission, requirePosSession } from "@/lib/pos-session-guard";
import { fail, ok } from "@/lib/http";
import { getSupabaseServiceClient } from "@/lib/supabase-admin";
import { isPos118TakeawayTarget,pos118ExclusiveTakeawayCandidateEnabled } from "@/lib/pos118/takeaway-cashier-server";
import { parsePos118CloseSnapshot,readPos118ClosedSnapshot,pos118CloseMetrics,type Pos118CloseSnapshot } from "@/lib/pos118/shift-close-contract";
import { calculateShiftSalesSummary } from "@/lib/pos-shift-sales-summary";
import { collectPagedShiftRows, collectShiftRowsForIds } from "@/lib/pos-shift-query-pagination";
import { startOfOpticalLocalDateUtc, resolveOpticalDailyShift, sumVerifiedOpticalDeposits, type OpticalLedgerPayment, type OpticalWorkOrderTotal } from "@/lib/pos-optical-daily-shift";
import { getOpticalShiftUiPolicy, type OpticalShiftUiPolicy } from "@/lib/server/optical-shift-ui-policy";

type ShiftRow = {
  id: string;
  tenant_id: string;
  branch_id: string;
  device_code: string | null;
  opened_by: string;
  closed_by: string | null;
  opened_at: string;
  closed_at: string | null;
  opening_cash: number | null;
  expected_cash: number | null;
  actual_cash: number | null;
  status: string;
  metadata: Record<string, unknown> | null;
};

type OrderRow = {
  id: string;
  order_no: string | null;
  shift_id: string | null;
  status: string;
  total_amount: number | null;
  grand_total: number | null;
  created_at: string;
};

type PaymentRow = {
  order_id: string | null;
  method: string;
  amount: number | null;
  created_at: string | null;
  status: string | null;
};

function toNumber(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isMissingColumnError(error: { code?: string | null; message?: string | null } | null | undefined, column: string) {
  if (!error) return false;
  const code = String(error.code ?? "");
  const message = String(error.message ?? "").toLowerCase();
  return code === "42703" || message.includes(`column "${column}"`) || message.includes(`.${column}`) || message.includes("does not exist");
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

function getBangkokDateBoundaryUtc(dateText: string, edge: "start" | "end") {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const hour = edge === "start" ? 0 : 23;
  const minute = edge === "start" ? 0 : 59;
  const second = edge === "start" ? 0 : 59;
  const ms = edge === "start" ? 0 : 999;
  return new Date(Date.UTC(year, month, day, hour, minute, second, ms) - BANGKOK_UTC_OFFSET_MS);
}

function resolveShiftSummaryEndAt(shift: ShiftRow, optical?: OpticalShiftUiPolicy) {
  if(optical?.enabled && optical.country && optical.timeZone) {
    const day=resolveOpticalDailyShift({openedAt:shift.opened_at,country:optical.country,
      approvedTimeZone:optical.timeZone});
    if(!day) return null;
    const cutoff=new Date(day.cutoffAt.getTime()-1); // end of local business day, exclusive midnight
    const closed=shift.closed_at?new Date(shift.closed_at):null;
    return closed && Number.isFinite(closed.getTime()) && closed<cutoff ? closed:cutoff;
  }
  const bangkokDayEnd = getBangkokDayEndUtc(shift.opened_at);
  if (!bangkokDayEnd) return shift.closed_at ? new Date(shift.closed_at) : null;
  const closedAt = shift.closed_at ? new Date(shift.closed_at) : null;
  if (!closedAt || Number.isNaN(closedAt.valueOf())) return bangkokDayEnd;
  return closedAt.getTime() < bangkokDayEnd.getTime() ? closedAt : bangkokDayEnd;
}

function isWithinShiftSummaryWindow(params: {
  createdAt: string | null | undefined;
  shift: ShiftRow | undefined;
  shiftEndAt: Date | undefined;
}) {
  const { createdAt, shift, shiftEndAt } = params;
  if (!createdAt || !shift || !shiftEndAt) return true;
  const created = new Date(createdAt);
  const opened = new Date(shift.opened_at);
  if (Number.isNaN(created.valueOf()) || Number.isNaN(opened.valueOf())) return true;
  return created.getTime() >= opened.getTime() && created.getTime() <= shiftEndAt.getTime();
}

export async function GET(request: Request) {
  try {
    const scope = await requirePosSession();
    requirePermission(scope, "shift:join");
    const role = scope.session.role;
    const canViewBranchWide = role === "owner" || role === "manager";
    if (canViewBranchWide) {
      requirePermission(scope, "reports:view");
    }

    const opticalPolicy=await getOpticalShiftUiPolicy(scope.session.tenant_id);
    if(opticalPolicy.enabled && !opticalPolicy.timeZone) return fail("optical_shift_timezone_required","IT must configure an IANA timezone for this Optical store.",409);
    const { searchParams } = new URL(request.url);
    const daysRaw = Number(searchParams.get("days") ?? 30);
    const days = Number.isFinite(daysRaw) ? Math.max(1, Math.min(90, Math.trunc(daysRaw))) : 30;
    const startDateRaw = String(searchParams.get("start_date") ?? "").trim();
    const endDateRaw = String(searchParams.get("end_date") ?? "").trim();
    const getDateBoundary=(value:string,edge:"start"|"end")=>{
      if(!opticalPolicy.enabled||!opticalPolicy.timeZone) return getBangkokDateBoundaryUtc(value,edge);
      const parsed=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      if(!parsed)return null;
      const localDay=edge==="start"?value:new Date(Date.UTC(Number(parsed[1]),Number(parsed[2])-1,Number(parsed[3])+1))
        .toISOString().slice(0,10);
      const bound=startOfOpticalLocalDateUtc(localDay,opticalPolicy.timeZone);
      return bound&&edge==="end"?new Date(bound.getTime()-1):bound;
    };
    const startDate = startDateRaw ? getDateBoundary(startDateRaw, "start") : null;
    const endDate = endDateRaw ? getDateBoundary(endDateRaw, "end") : null;
    const view = String(searchParams.get("view") ?? "auto").trim().toLowerCase();
    const selfOnly = canViewBranchWide ? view === "self" : true;
    const branchFilterRaw = String(searchParams.get("branch_id") ?? "all").trim();
    const branchFilter = canViewBranchWide ? branchFilterRaw : scope.session.branch_id;
    const useAllBranches = canViewBranchWide && (!branchFilter || branchFilter === "all");

    const startedAfter = (startDate ?? new Date(Date.now() - days * 24 * 60 * 60 * 1000)).toISOString();
    const supabase = getSupabaseServiceClient();

    const branchOptionsResult = canViewBranchWide
      ? await supabase
          .from("branches")
          .select("id,code,name,is_active")
          .eq("tenant_id", scope.session.tenant_id)
          .eq("is_active", true)
          .order("name", { ascending: true })
      : await supabase
          .from("branches")
          .select("id,code,name,is_active")
          .eq("tenant_id", scope.session.tenant_id)
          .eq("id", scope.session.branch_id)
          .eq("is_active", true)
          .limit(1);

    if (branchOptionsResult.error) {
      return fail("shift_branch_options_query_failed", branchOptionsResult.error.message, 500);
    }

    const branchOptions = ((branchOptionsResult.data ?? []) as Array<{ id: string; code: string | null; name: string | null; is_active: boolean }>)
      .filter((row) => row.is_active)
      .map((row) => ({ id: row.id, code: row.code, name: row.name }));
    const allowedBranchIds = new Set(branchOptions.map((branch) => branch.id));

    if (!useAllBranches && branchFilter && !allowedBranchIds.has(branchFilter)) {
      return fail("branch_filter_forbidden", "Selected branch is not accessible for this user.", 403);
    }

    const { data: shiftRows, error: shiftError } = await collectPagedShiftRows(async (from, to) => {
      let shiftsQuery = supabase
        .from("shifts")
        .select("id,tenant_id,branch_id,device_code,opened_by,closed_by,opened_at,closed_at,opening_cash,expected_cash,actual_cash,status,metadata")
        .eq("tenant_id", scope.session.tenant_id)
        .gte("opened_at", startedAfter)
        .order("opened_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to);
      if (endDate) {
        shiftsQuery = shiftsQuery.lte("opened_at", endDate.toISOString());
      }
      if (!canViewBranchWide || !useAllBranches) {
        const targetBranchId = canViewBranchWide ? branchFilter : scope.session.branch_id;
        if (targetBranchId) shiftsQuery = shiftsQuery.eq("branch_id", targetBranchId);
      }
      if (selfOnly) shiftsQuery = shiftsQuery.eq("opened_by", scope.session.user_id);
      return shiftsQuery;
    });
    if (shiftError) {
      return fail("shift_history_query_failed", shiftError.message, 500);
    }

    const shifts = ((shiftRows ?? []) as ShiftRow[]).map((row) => ({
      ...row,
      opening_cash: toNumber(row.opening_cash),
      expected_cash: row.expected_cash === null ? null : toNumber(row.expected_cash),
      actual_cash: row.actual_cash === null ? null : toNumber(row.actual_cash)
    }));

    // Preview is always the authenticated terminal's current shift, regardless
    // of history date/branch filter. A failed preview is not a zero balance.
    const pos118CloseRequired=pos118ExclusiveTakeawayCandidateEnabled()&&isPos118TakeawayTarget(scope);
    let pos118Current:Pos118CloseSnapshot|null=null;
    if(pos118CloseRequired && scope.session.shift_id){
      const r=await supabase.rpc("pos118_shift_close_preview_v1",{p_session:scope.session.id});
      if(!r.error){try{pos118Current=parsePos118CloseSnapshot(r.data,scope.session.shift_id);}catch{/* unavailable */}}
    }
    const pos118CurrentPreview=pos118Current?{
      shift_id:pos118Current.shift_id,opening_cash:pos118Current.opening_cash_satang/100,
      expected_cash:pos118Current.expected_cash_satang/100,metrics:pos118CloseMetrics(pos118Current)
    }:null;
    const pos118CurrentState=pos118CloseRequired?{pos118_close_required:true,pos118_current_preview:pos118CurrentPreview}:{};
    if (shifts.length === 0) {
      return ok({
        filters: {
          days,
          self_only: selfOnly,
          can_view_branch_wide: canViewBranchWide,
          selected_branch_id: useAllBranches ? "all" : branchFilter,
          branch_options: branchOptions
        },
        summary: {
          shift_count: 0,
          order_count: 0,
          cancelled_order_count: 0,
          sales_total: 0,
          cash_total: 0,
          transfer_total: 0,
          deposit_total: opticalPolicy.financeEnabled ? 0 : null,
          deposit_cash: opticalPolicy.financeEnabled ? 0 : null,
          deposit_transfer: opticalPolicy.financeEnabled ? 0 : null
        },
        optical_policy: opticalPolicy,
        ...pos118CurrentState,
        shifts: []
      });
    }

    const pos118Closed=new Map<string,Pos118CloseSnapshot>();
    for(const shift of shifts){
      const snapshot=readPos118ClosedSnapshot(shift);
      if(snapshot){
        if(shift.expected_cash!==snapshot.expected_cash_satang/100)throw Error("pos118_close_snapshot_mismatch");
        pos118Closed.set(shift.id,snapshot);
      }
    }
    const pos118SnapshotFor=(id:string)=>pos118Closed.get(id)??(pos118Current?.shift_id===id?pos118Current:null);
    const shiftIds = shifts.map((shift) => shift.id);
    const shiftMap = new Map<string, ShiftRow>(shifts.map((shift) => [shift.id, shift]));
    const shiftEndAtMap = new Map<string, Date | undefined>(
      shifts.map((shift) => [shift.id, pos118SnapshotFor(shift.id) ? new Date(shift.closed_at??Date.now()) : resolveShiftSummaryEndAt(shift,opticalPolicy) ?? undefined])
    );
    const branchIds = Array.from(new Set(shifts.map((shift) => shift.branch_id).filter((id) => Boolean(id))));
    const userIds = Array.from(new Set(shifts.flatMap((shift) => [shift.opened_by, shift.closed_by]).filter((id): id is string => Boolean(id))));

    const branchResult = branchIds.length
      ? await supabase
          .from("branches")
          .select("id,code,name")
          .in("id", branchIds)
      : { data: [], error: null };

    if (branchResult.error) {
      return fail("shift_branches_query_failed", branchResult.error.message, 500);
    }

    const branchMap = new Map(
      ((branchResult.data ?? []) as Array<{ id: string; code: string | null; name: string | null }>).map((row) => [
        row.id,
        { code: row.code, name: row.name }
      ])
    );
    const usersResult = userIds.length
      ? await supabase.from("users_profiles").select("id,full_name").in("id", userIds)
      : { data: [], error: null };
    if (usersResult.error) {
      return fail("shift_users_query_failed", usersResult.error.message, 500);
    }
    const userMap = new Map(
      ((usersResult.data ?? []) as Array<{ id: string; full_name: string | null }>).map((row) => [
        row.id,
        row.full_name ?? row.id
      ])
    );

    const ordersQuery = await collectShiftRowsForIds(shiftIds, async (batch, from, to) =>
      supabase
        .from("orders")
        .select("id,order_no,shift_id,status,total_amount,grand_total,created_at")
        .eq("tenant_id", scope.session.tenant_id)
        .in("shift_id", batch)
        .order("id", { ascending: true })
        .range(from, to)
    );

    if (ordersQuery.error) {
      return fail("shift_orders_query_failed", ordersQuery.error.message, 500);
    }

    const orders = (ordersQuery.data ?? []) as OrderRow[];
    const orderIdToShift = new Map(
      orders.filter((order) => order.shift_id).map((order) => [order.id, order.shift_id as string])
    );
    const orderIdsForPayments = Array.from(orderIdToShift.keys());
    const paymentsByOrder = await collectShiftRowsForIds(orderIdsForPayments, async (batch, from, to) =>
      supabase
        .from("payments")
        .select("order_id,method,amount,created_at,status")
        .eq("tenant_id", scope.session.tenant_id)
        .in("order_id", batch)
        .order("id", { ascending: true })
        .range(from, to)
    );
    if (paymentsByOrder.error) {
      return fail("shift_payments_query_failed", paymentsByOrder.error.message, 500);
    }
    const paymentRows = (paymentsByOrder.data ?? []) as PaymentRow[];
    const paymentsByOrderId = new Map<string, PaymentRow[]>();
    for (const payment of paymentRows) {
      if (!payment.order_id) continue;
      const items = paymentsByOrderId.get(payment.order_id) ?? [];
      items.push(payment);
      paymentsByOrderId.set(payment.order_id, items);
    }
    const ordersByShift = new Map<string, OrderRow[]>();
    const paymentsByShift = new Map<string, PaymentRow[]>();
    for (const order of orders) {
      if (!order.shift_id) continue;
      const items = ordersByShift.get(order.shift_id) ?? [];
      items.push(order);
      ordersByShift.set(order.shift_id, items);
    }
    for (const payment of paymentRows) {
      const shiftId = payment.order_id ? orderIdToShift.get(payment.order_id) : null;
      if (!shiftId) continue;
      const items = paymentsByShift.get(shiftId) ?? [];
      items.push(payment);
      paymentsByShift.set(shiftId, items);
    }

    // Read the isolated Optical ledger only when IT explicitly approves both
    // optical finance modules and the rollout flag. Never change shared orders
    // or treat deposits as completed sales.
    const depositByShift=new Map<string, ReturnType<typeof sumVerifiedOpticalDeposits>>();
    if(opticalPolicy.financeEnabled && opticalPolicy.currency) {
      const ledgerResult=await collectShiftRowsForIds(shiftIds,async(batch,from,to)=>
        supabase.from("optical_payment_ledger")
          .select("shift_id,branch_id,work_order_id,request_id,method,currency_code,amount,cumulative_paid,received_at,verified_by")
          .eq("tenant_id",scope.session.tenant_id).in("shift_id",batch)
          .order("id",{ascending:true}).range(from,to)
      );
      if(ledgerResult.error) return fail("optical_shift_ledger_query_failed",ledgerResult.error.message,500);
      const ledger=(ledgerResult.data??[]) as OpticalLedgerPayment[];
      const workIds=[...new Set(ledger.map(x=>x.work_order_id))];
      const workResult=await collectShiftRowsForIds(workIds,async(batch,from,to)=>
        supabase.from("optical_work_orders")
          .select("id,branch_id,total_amount,currency_code")
          .eq("tenant_id",scope.session.tenant_id).in("id",batch)
          .order("id",{ascending:true}).range(from,to)
      );
      if(workResult.error) return fail("optical_shift_work_orders_query_failed",workResult.error.message,500);
      const workOrders=(workResult.data??[]) as OpticalWorkOrderTotal[];
      for(const shift of shifts) {
        const cutoff=shiftEndAtMap.get(shift.id);
        if(!cutoff) continue;
        depositByShift.set(shift.id,sumVerifiedOpticalDeposits({
          shiftId:shift.id,branchId:shift.branch_id,currency:opticalPolicy.currency,
          received:ledger,orders:workOrders,
          openedAt:new Date(shift.opened_at),cutoffAt:new Date(cutoff.getTime()+1)
        }));
      }
    }

    // Exactly the same reconciliation used by the close response and 58mm receipt.
    const totalsByShift = new Map<string, ReturnType<typeof calculateShiftSalesSummary>>(
      shifts.map((shift) => [
        shift.id,
        calculateShiftSalesSummary({
          orders: ordersByShift.get(shift.id) ?? [],
          payments: paymentsByShift.get(shift.id) ?? [],
          openedAt: shift.opened_at,
          endAt: shiftEndAtMap.get(shift.id) ?? new Date(shift.closed_at ?? Date.now())
        })
      ])
    );

    const payloadShifts = shifts.map((shift) => {
      const snapshot=pos118SnapshotFor(shift.id);
      const totals = snapshot?pos118CloseMetrics(snapshot):totalsByShift.get(shift.id) ?? {
        order_count: 0,
        cancelled_order_count: 0,
        sales_total: 0,
        cash_total: 0,
        transfer_total: 0
      };
      return {
        ...shift,
        branch_code: branchMap.get(shift.branch_id)?.code ?? null,
        branch_name: branchMap.get(shift.branch_id)?.name ?? null,
        opened_by_name: userMap.get(shift.opened_by) ?? shift.opened_by,
        closed_by_name: shift.closed_by ? userMap.get(shift.closed_by) ?? shift.closed_by : null,
        summary_cutoff_at: (shiftEndAtMap.get(shift.id) ?? null)?.toISOString() ?? null,
        metrics: {
          ...totals,
          deposit_total: opticalPolicy.financeEnabled ? (depositByShift.get(shift.id)?.deposit_total ?? 0) : null,
          deposit_cash: opticalPolicy.financeEnabled ? (depositByShift.get(shift.id)?.deposit_cash ?? 0) : null,
          deposit_transfer: opticalPolicy.financeEnabled ? (depositByShift.get(shift.id)?.deposit_transfer ?? 0) : null
        },
        bills: (ordersByShift.get(shift.id) ?? [])
          .filter((order) => {
            const createdAt = new Date(order.created_at).getTime();
            const cutoff = shiftEndAtMap.get(shift.id)?.getTime() ?? Date.now();
            return snapshot!==null || (Number.isFinite(createdAt) && createdAt >= new Date(shift.opened_at).getTime() && createdAt <= cutoff);
          })
          .map((order) => {
            const paid=(paymentsByOrderId.get(order.id)??[]).filter(p=>p.status==="paid");
            // Exact attached-shift totals; refund is shown separately, not by
            // rewriting the original bill or payment. Include transfer alias.
            const metrics = snapshot?{
              sales_total:order.status==="completed"?toNumber(order.grand_total??order.total_amount):0,
              cash_total:order.status==="completed"?paid.filter(p=>p.method==="cash").reduce((a,p)=>a+toNumber(p.amount),0):0,
              transfer_total:order.status==="completed"?paid.filter(p=>["transfer","bank_transfer"].includes(p.method)).reduce((a,p)=>a+toNumber(p.amount),0):0
            }:calculateShiftSalesSummary({
              orders: [order],
              payments: paymentsByOrderId.get(order.id) ?? [],
              openedAt: shift.opened_at,
              endAt: shiftEndAtMap.get(shift.id) ?? new Date(shift.closed_at ?? Date.now())
            });
            return {
              id: order.id,
              order_no: order.order_no,
              created_at: order.created_at,
              status: order.status,
              total: metrics.sales_total,
              cash_total: metrics.cash_total,
              transfer_total: metrics.transfer_total
            };
          })
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
      };
    });

    const summary = payloadShifts.reduce(
      (acc, shift) => {
        acc.shift_count += 1;
        acc.order_count += shift.metrics.order_count;
        acc.cancelled_order_count += shift.metrics.cancelled_order_count;
        acc.sales_total += shift.metrics.sales_total;
        acc.cash_total += shift.metrics.cash_total;
        acc.transfer_total += shift.metrics.transfer_total;
        if(opticalPolicy.financeEnabled) {
          acc.deposit_total = (acc.deposit_total ?? 0) + (shift.metrics.deposit_total ?? 0);
          acc.deposit_cash = (acc.deposit_cash ?? 0) + (shift.metrics.deposit_cash ?? 0);
          acc.deposit_transfer = (acc.deposit_transfer ?? 0) + (shift.metrics.deposit_transfer ?? 0);
        }
        return acc;
      },
      {
        shift_count: 0,
        order_count: 0,
        cancelled_order_count: 0,
        sales_total: 0,
        cash_total: 0,
        transfer_total: 0,
        deposit_total: opticalPolicy.financeEnabled ? 0 : null,
        deposit_cash: opticalPolicy.financeEnabled ? 0 : null,
        deposit_transfer: opticalPolicy.financeEnabled ? 0 : null
      }
    );

    const hasPos118=payloadShifts.some(s=>pos118SnapshotFor(s.id)!==null);
    const refundSummary=hasPos118?{
      refund_cash_total:payloadShifts.reduce((sum,s)=>sum+(pos118SnapshotFor(s.id)?.refund_cash_satang??0),0)/100,
      net_sales_total:summary.sales_total-payloadShifts.reduce((sum,s)=>sum+(pos118SnapshotFor(s.id)?.refund_cash_satang??0),0)/100
    }:{};
    return ok({
      filters: {
        days,
        self_only: selfOnly,
        can_view_branch_wide: canViewBranchWide,
        selected_branch_id: useAllBranches ? "all" : branchFilter,
        branch_options: branchOptions
      },
      summary:{...summary,...refundSummary},
      ...pos118CurrentState,
      optical_policy: opticalPolicy,
      shifts: payloadShifts
    });
  } catch (error) {
    if (error instanceof PosGuardError) {
      return fail(error.code, error.message, error.status);
    }
    return fail("shift_history_failed", error instanceof Error ? error.message : "Unknown error.", 500);
  }
}
