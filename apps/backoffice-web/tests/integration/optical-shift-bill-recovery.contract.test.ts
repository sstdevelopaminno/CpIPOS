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

  it("Optical basic history shows authoritative pending evidence and does not use cached history to authorize cancellation", () => {
    expect(basicHistory).toContain("readShiftBillRecovery(window.location.search)");
    expect(basicHistory).toContain("item.id === recovery.orderId && item.shiftId === recovery.shiftId");
    expect(basicHistory).toContain("OpticalPendingBillsPanel");
    expect(basicHistory).toContain("verifiedPending.blockers.some");
    expect(basicHistory).not.toContain("cancelPendingBill(");
    expect(basicHistory).not.toContain("cancellation_approval_id: approvalId");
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

describe("Optical concurrent opening preserves business-day and print guards", () => {
  it("uses the guarded reuse path when a competing request wins the unique index", () => {
    const route = source("src/app/api/pos/shifts/open/route.ts");
    const start = route.indexOf("async function reuseExistingShift(");
    const end = route.indexOf("const existingLookup = await findExistingOpenShift()", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const reuse = route.slice(start,end);
    expect(reuse).toContain('if (opticalShift.enabled)');
    expect(reuse).toContain('activeMode !== "optical_daily"');
    expect(reuse).toContain('Date.now() >= day.cutoffAt.getTime()');
    expect(reuse.indexOf("optical_existing_overdue_shift_requires_close")).toBeLessThan(reuse.indexOf("await bindSessionToShift"));
    expect(reuse).toContain('reused_existing_shift: true');
    expect(reuse).not.toContain("tryOpticalShiftTransition");
    expect(route).toMatch(/if \(isUniqueViolationError\(createError\)\)[\s\S]*?return reuseExistingShift\(conflictLookup.data\)/);
    expect(route.indexOf("const bindErrorResponse = await bindSessionToShift(createdShift.id)")).toBeLessThan(route.indexOf("const rwPrintStatus ="));
  });
});
