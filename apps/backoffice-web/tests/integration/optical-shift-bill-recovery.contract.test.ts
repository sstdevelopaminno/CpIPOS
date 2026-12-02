import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("Optical pending-bill shift recovery and opening/closing invariants", () => {
  const guard = source("src/components/pos/pos-shift-cycle-guard-core.tsx");
  const shiftMenu = source("src/components/pos/pos-shift-history-module.tsx");
  const basicHistory = source("src/components/pos-preview/pos-optical-basic-sales-history.tsx");
  const normalHistory = source("src/components/pos-preview/pos-sales-list-workspace.tsx");
  const closeRoute = source("src/app/api/pos/shifts/close/route.ts");
  const openRoute = source("src/app/api/pos/shifts/open/route.ts");
  const cancelRoute = source("src/app/api/pos/orders/[orderId]/cancel/route.ts");

  it("navigates to the exact pending order and keeps the reminder grace bounded", () => {
    expect(guard).toContain("shiftBillRecoveryHref(shift.id, orderId)");
    expect(guard).toContain("router.push(recoveryUrl)");
    expect(guard).toContain("SHIFT_BILL_RECOVERY_STORAGE_KEY");
    expect(shiftMenu).toContain("setCloseRecoveryHref(link)");
    expect(shiftMenu).toContain("href={closeRecoveryHref}");
    expect(normalHistory).toContain('setQuickRange("all")');
    expect(normalHistory).toContain("readShiftBillRecovery(window.location.search)");
    expect(normalHistory).toContain("row.id, row.billNo");
  });

  it("does not deadlock pending lookup when recovery grace is restored on remount", () => {
    expect(guard).toContain("if(!opticalPendingShiftId)return;");
    expect(guard).not.toContain("if(!opticalPendingShiftId || dismissedBlockerShiftId===opticalPendingShiftId)return;");
    expect(guard).toContain("},[opticalPendingShiftId,opticalPendingRefresh]);");
    expect(guard).toContain('pathname === "/preview/pos/sales-list"');
    expect(guard).toContain('if (!opticalPolicy?.enabled) setDismissedBlockerShiftId(shift.id)');
    expect(guard).toContain("if (recoveryUrl) {\n        setDismissedBlockerShiftId(shift.id);");
    expect(guard).toContain("setOpticalPendingRefresh(v=>v+1)");
    expect(guard).toContain("readShiftBillRecovery(window.location.search)");
    expect(guard).toContain("direct?.shiftId === shift.id ? direct.orderId : undefined");
    expect(guard).toContain('hasPendingCloseBlockers || (opticalPolicy?.enabled===true && pathname === "/preview/pos/sales-list")');
    expect(guard).toContain("!verifiedOpticalPending && !opticalPendingFailed");
  });

  it("Optical basic history retains normal read-only reporting; only targeted recovery has an authorized cancellation", () => {
    expect(basicHistory).toContain("readShiftBillRecovery(window.location.search)");
    expect(basicHistory).toContain("item.id === recovery.orderId && item.shiftId === recovery.shiftId");
    expect(basicHistory).toContain('recoveryBill.paymentStatus === "unpaid"');
    expect(basicHistory).toContain('action="cancel_bill"');
    expect(basicHistory).toContain('targetTable="orders"');
    expect(basicHistory).toContain("/api/pos/orders/");
    expect(basicHistory).toContain("cancellation_approval_id: approvalId");
    expect(basicHistory).not.toContain('method: "DELETE"');
    expect(basicHistory).not.toContain('from("payments")');
  });

  it("leaves financial shift blockers and the transactional manager-PIN cancel flow intact", () => {
    expect(closeRoute).toContain("if (opticalDailyShift)");
    expect(closeRoute).toContain('code:"shift_has_open_bills"');
    expect(closeRoute).toContain("shouldClearOpenBills && !opticalDailyShift");
    expect(closeRoute).toContain("closingCash === null");
    expect(openRoute).toContain("optical_existing_overdue_shift_requires_close");
    expect(cancelRoute).toContain("cancel_queued_pos_order_and_restore_stock_tx");
    expect(cancelRoute).toContain('.eq("action", "cancel_bill")');
  });
});
