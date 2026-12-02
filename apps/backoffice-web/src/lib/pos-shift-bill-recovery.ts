/**
 * Client navigation only. IDs in query parameters are NOT authorization:
 * sales-list and cancellation APIs enforce the authenticated tenant, branch,
 * role and manager approval independently.
 */
export const SHIFT_BILL_RECOVERY_GRACE_MS = 5 * 60 * 1000;
export const SHIFT_BILL_RECOVERY_STORAGE_KEY = "cpipos_shift_bill_recovery_v1";
const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const SALES_LIST_PATH = "/preview/pos/sales-list";

export function shiftBillRecoveryHref(shiftId: string, orderId: string | null | undefined) {
  if (!UUID.test(shiftId) || !orderId || !UUID.test(orderId)) return null;
  const params = new URLSearchParams({ recover_shift: shiftId, recover_order: orderId });
  return `${SALES_LIST_PATH}?${params.toString()}`;
}

export function readShiftBillRecovery(search: string) {
  const params = new URLSearchParams(search);
  const shiftId = params.get("recover_shift");
  const orderId = params.get("recover_order");
  return shiftId && orderId && UUID.test(shiftId) && UUID.test(orderId)
    ? { shiftId, orderId }
    : null;
}

export type ShiftBillRecoveryGrace = { shiftId: string; expiresAt: number };

export function newShiftBillRecoveryGrace(shiftId: string, now = Date.now()): ShiftBillRecoveryGrace | null {
  return UUID.test(shiftId) && Number.isFinite(now)
    ? { shiftId, expiresAt: now + SHIFT_BILL_RECOVERY_GRACE_MS }
    : null;
}

export function isShiftBillRecoveryGraceActive(value: unknown, shiftId: string, now = Date.now()) {
  if (!value || typeof value !== "object" || !UUID.test(shiftId)) return false;
  const grant = value as Partial<ShiftBillRecoveryGrace>;
  return grant.shiftId === shiftId &&
    typeof grant.expiresAt === "number" && Number.isFinite(grant.expiresAt) &&
    grant.expiresAt > now && grant.expiresAt <= now + SHIFT_BILL_RECOVERY_GRACE_MS;
}
