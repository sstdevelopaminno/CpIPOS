import "server-only";

type DeviceSessionAccessInput = {
  activeSessionUserId?: string | null;
  employeeUserId: string;
  employeePermissions: string[];
};

export type DeviceSessionAccessDecision =
  | {
      ok: true;
      shouldRevokeExistingSession: boolean;
      overrideApplied: boolean;
    }
  | {
      ok: false;
      code: "device_in_use";
      status: 409;
      message: string;
    };

export function canOverrideInUseDevice(permissions: string[]) {
  return permissions.includes("pos.device.override_in_use");
}

export function resolveDeviceSessionAccess(input: DeviceSessionAccessInput): DeviceSessionAccessDecision {
  const activeSessionUserId = String(input.activeSessionUserId ?? "").trim();
  if (!activeSessionUserId) {
    return { ok: true, shouldRevokeExistingSession: false, overrideApplied: false };
  }

  const canOverride = canOverrideInUseDevice(input.employeePermissions);

  // Owner/manager override is additive, not destructive. An authorized owner or
  // manager may enter the same physical POS while a cashier session remains
  // active; the existing cashier must not be logged out as a side effect.
  // Database uniqueness for active device sessions is scoped to non-override
  // frontline roles by the accompanying migration.
  if (canOverride) {
    return {
      ok: true,
      shouldRevokeExistingSession: false,
      overrideApplied: activeSessionUserId !== input.employeeUserId
    };
  }

  if (activeSessionUserId === input.employeeUserId) {
    // A normal cashier re-entering the same device replaces only their stale/current
    // session so the one-frontline-session-per-device rule stays deterministic.
    return { ok: true, shouldRevokeExistingSession: true, overrideApplied: false };
  }

  return {
    ok: false,
    code: "device_in_use",
    status: 409,
    message: "เครื่องนี้ยังมีผู้ใช้งานค้างอยู่ พนักงานขายต้องเลือกเครื่องอื่น หรือให้ผู้จัดการ/เจ้าของร้านเข้าแทน"
  };
}

export type TerminalOccupancySession = {
  role: string;
  shift_id: string | null;
};

export type OpticalTerminalOccupancyContext = {
  openDeviceCodes: ReadonlySet<string>;
  hasUnscopedOpenShift: boolean;
};

export function isUnboundPrivilegedSession(session: TerminalOccupancySession) {
  return (session.role === "owner" || session.role === "manager") && session.shift_id === null;
}

/**
 * Optical-only: an unbound owner/manager session is additive, not an exclusive
 * cashier reservation, when the authoritative shift lookup confirms the
 * terminal has no open shift. Never revoke it or ignore a frontline session.
 * An unscoped open shift conservatively blocks this exception for the branch.
 */
export function blocksTerminalOccupancy(
  session: TerminalOccupancySession,
  deviceCode: string,
  opticalContext: OpticalTerminalOccupancyContext | null
) {
  if (!opticalContext || opticalContext.hasUnscopedOpenShift ||
      opticalContext.openDeviceCodes.has(deviceCode.trim().toUpperCase())) return true;
  return !isUnboundPrivilegedSession(session);
}

/** Never let a same-user row hide a different employee's blocking session.
 * Both chooser and select use this rule; override permissions are checked separately.
 */
export function pickBlockingTerminalSession<T extends { user_id: string }>(
  rows: T[], employeeUserId: string
): T | null {
  return rows.find(row => row.user_id !== employeeUserId) ?? rows[0] ?? null;
}

/** Missing assignment means branch-wide access by existing policy. A configured
 * single-device assignment must match a real device; deletion must not broaden it.
 * Query failures are rejected by the caller before invoking this policy.
 */
export function permitsAssignedDevice(
  assignment: { scope_mode: string; device_id: string | null } | null,
  selectedDeviceId: string
): boolean {
  if (!selectedDeviceId) return false;
  if (!assignment) return true;
  if (assignment.scope_mode === "all_devices") return true;
  return assignment.scope_mode === "single_device" &&
    assignment.device_id !== null && assignment.device_id === selectedDeviceId;
}
