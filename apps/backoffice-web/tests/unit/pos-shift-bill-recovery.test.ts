import { describe, expect, it } from "vitest";
import {
  SHIFT_BILL_RECOVERY_GRACE_MS, isShiftBillRecoveryGraceActive,
  newShiftBillRecoveryGrace, readShiftBillRecovery, shiftBillRecoveryHref
} from "../../src/lib/pos-shift-bill-recovery";

const shiftId = "30a058c1-2b23-4b4c-a521-0a5cf370899c";
const orderId = "d662bded-1493-4823-b598-10a556fd735f";

describe("safe shift → pending bill recovery navigation", () => {
  it("uses an exact order ID and shift ID, not a non-unique bill number", () => {
    const href = shiftBillRecoveryHref(shiftId, orderId);
    expect(href).toContain("/preview/pos/sales-list?");
    expect(readShiftBillRecovery(href!.split("?")[1])).toEqual({ shiftId, orderId });
    expect(shiftBillRecoveryHref(shiftId, "TKO-261128-001")).toBeNull();
    expect(shiftBillRecoveryHref("bad", orderId)).toBeNull();
  });

  it("rejects malformed/deceptive deep links", () => {
    expect(readShiftBillRecovery("?recover_shift=no&recover_order=no")).toBeNull();
    expect(readShiftBillRecovery("?recover_shift=" + shiftId + "&recover_order=TKO-261128-001")).toBeNull();
    expect(readShiftBillRecovery("")).toBeNull();
  });

  it("limits UI recovery grace to 5 minutes for the exact same shift", () => {
    const now = Date.UTC(2026, 11, 2);
    const grant = newShiftBillRecoveryGrace(shiftId, now);
    expect(grant).toEqual({ shiftId, expiresAt: now + SHIFT_BILL_RECOVERY_GRACE_MS });
    expect(isShiftBillRecoveryGraceActive(grant, shiftId, now + SHIFT_BILL_RECOVERY_GRACE_MS - 1)).toBe(true);
    expect(isShiftBillRecoveryGraceActive(grant, shiftId, now + SHIFT_BILL_RECOVERY_GRACE_MS)).toBe(false);
    expect(isShiftBillRecoveryGraceActive(grant, orderId, now)).toBe(false);
    expect(isShiftBillRecoveryGraceActive({ shiftId, expiresAt: now + 86400000 }, shiftId, now)).toBe(false);
  });
});
