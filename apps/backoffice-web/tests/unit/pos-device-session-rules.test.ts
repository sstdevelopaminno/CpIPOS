import { describe, expect, it } from "vitest";
import { blocksTerminalOccupancy, pickBlockingTerminalSession, permitsAssignedDevice, resolveDeviceSessionAccess } from "@/lib/server/pos-device-session-rules";

describe("resolveDeviceSessionAccess", () => {
  it("allows a free device without revoking anything", () => {
    expect(
      resolveDeviceSessionAccess({
        activeSessionUserId: null,
        employeeUserId: "user-1",
        employeePermissions: []
      })
    ).toEqual({ ok: true, shouldRevokeExistingSession: false, overrideApplied: false });
  });

  it("recycles an existing session when the same employee re-enters the same device", () => {
    expect(
      resolveDeviceSessionAccess({
        activeSessionUserId: "user-1",
        employeeUserId: "user-1",
        employeePermissions: []
      })
    ).toEqual({ ok: true, shouldRevokeExistingSession: true, overrideApplied: false });
  });

  it("blocks a different employee without device override permission", () => {
    expect(
      resolveDeviceSessionAccess({
        activeSessionUserId: "user-1",
        employeeUserId: "user-2",
        employeePermissions: ["pos.sales.access"]
      })
    ).toMatchObject({ ok: false, code: "device_in_use", status: 409 });
  });

  it("allows manager or owner access without revoking an existing cashier session", () => {
    expect(
      resolveDeviceSessionAccess({
        activeSessionUserId: "user-1",
        employeeUserId: "user-2",
        employeePermissions: ["pos.sales.access", "pos.device.override_in_use"]
      })
    ).toEqual({ ok: true, shouldRevokeExistingSession: false, overrideApplied: true });
  });
});

describe("Optical terminal occupancy", () => {
  const noOpenShift = { openDeviceCodes: new Set<string>(), hasUnscopedOpenShift: false };
  const idleOwner = { role: "owner", shift_id: null };
  it("allows a frontline cashier to enter without revoking an unbound owner or manager when the register has no open shift", () => {
    expect(blocksTerminalOccupancy(idleOwner, "POS-001", noOpenShift)).toBe(false);
    expect(blocksTerminalOccupancy({role:"manager",shift_id:null}, "POS-001", noOpenShift)).toBe(false);
    expect(resolveDeviceSessionAccess({activeSessionUserId:null,employeeUserId:"staff",employeePermissions:["pos.sales.access"]})).toEqual(
      {ok:true,shouldRevokeExistingSession:false,overrideApplied:false}
    );
  });
  it("preserves every frontline session and every shift-bound privileged session", () => {
    for (const role of ["staff","cashier","accountant","unknown"]) {
      expect(blocksTerminalOccupancy({role,shift_id:null}, "POS-001", noOpenShift)).toBe(true);
    }
    expect(blocksTerminalOccupancy({role:"owner",shift_id:"shift-1"}, "POS-001", noOpenShift)).toBe(true);
  });
  it("preserves occupancy with an open shift on the same or unscoped device", () => {
    expect(blocksTerminalOccupancy(idleOwner, "pos-001", {openDeviceCodes:new Set(["POS-001"]),hasUnscopedOpenShift:false})).toBe(true);
    expect(blocksTerminalOccupancy(idleOwner, "POS-001", {openDeviceCodes:new Set(),hasUnscopedOpenShift:true})).toBe(true);
    expect(blocksTerminalOccupancy(idleOwner, "POS-001", {openDeviceCodes:new Set(["POS-002"]),hasUnscopedOpenShift:false})).toBe(false);
  });
  it("preserves non-Optical and unavailable-policy behavior", () => {
    expect(blocksTerminalOccupancy(idleOwner, "POS-001", null)).toBe(true);
  });
});

describe("mixed terminal sessions", () => {
  it("does not allow own session to hide any different blocking cashier", () => {
    const own = {user_id:"staff", id:"own"};
    const foreign = {user_id:"other", id:"other"};
    expect(pickBlockingTerminalSession([own, foreign], "staff")).toBe(foreign);
    expect(pickBlockingTerminalSession([foreign, own], "staff")).toBe(foreign);
    expect(resolveDeviceSessionAccess({
      activeSessionUserId:pickBlockingTerminalSession([own,foreign],"staff")?.user_id,
      employeeUserId:"staff",employeePermissions:["pos.sales.access"]
    })).toMatchObject({ok:false,code:"device_in_use"});
    expect(pickBlockingTerminalSession([own],"staff")).toBe(own);
    expect(pickBlockingTerminalSession([],"staff")).toBeNull();
  });
});

describe("cashier device scope fail-closed policy", () => {
  it("preserves the existing no-assignment and explicit all-device policy", () => {
    expect(permitsAssignedDevice(null,"device-1")).toBe(true);
    expect(permitsAssignedDevice({scope_mode:"all_devices",device_id:null},"device-1")).toBe(true);
  });
  it("requires the exact assigned device and rejects deleted or malformed assignments", () => {
    expect(permitsAssignedDevice({scope_mode:"single_device",device_id:"device-1"},"device-1")).toBe(true);
    expect(permitsAssignedDevice({scope_mode:"single_device",device_id:"device-1"},"device-2")).toBe(false);
    expect(permitsAssignedDevice({scope_mode:"single_device",device_id:null},"device-1")).toBe(false);
    expect(permitsAssignedDevice({scope_mode:"invalid",device_id:"device-1"},"device-1")).toBe(false);
    expect(permitsAssignedDevice(null,"")).toBe(false);
  });
});
