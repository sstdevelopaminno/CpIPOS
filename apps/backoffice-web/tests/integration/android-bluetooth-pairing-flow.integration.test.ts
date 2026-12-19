import { afterEach, describe, expect, it, vi } from "vitest";
import { isSameBluetoothProfile, readPairedBluetoothPrinters } from "@/components/backoffice/printer-connection-manager-session-setup";

const printer = {
  address: "AA:BB:CC:DD:EE:FF", physical_fingerprint: "bluetooth:mac:aa:bb:cc:dd:ee:ff",
  name: "GLPrinter", printer_name_hint: true, native_transport_candidate: true,
};

function stubInventory(devices: unknown[], options: { enabled?: boolean; permission?: boolean } = {}) {
  const getInventory = vi.fn(() => JSON.stringify({
    bluetooth: { enabled: options.enabled ?? true, connect_permission_granted: options.permission ?? true, bonded_devices: devices },
  }));
  const openSettings = vi.fn();
  vi.stubGlobal("window", { CpiposMdm: { printerInventoryJson: getInventory, openBluetoothSettings: openSettings } });
  return { getInventory, openSettings };
}

afterEach(() => vi.unstubAllGlobals());

describe("Android Bluetooth local pairing discovery", () => {
  it("shows a newly bonded printer when the app returns to the discovery page", () => {
    const devices: unknown[] = [];
    const { getInventory, openSettings } = stubInventory(devices);
    expect(readPairedBluetoothPrinters("POS-118", "branch-test")).toEqual([]);
    devices.push(printer);
    const [local] = readPairedBluetoothPrinters("POS-118", "branch-test");
    expect(local).toMatchObject({
      display_name: "GLPrinter", printer_profile_id: null, runtime_device_code: "POS-118",
      status: "checking", device_fingerprint: printer.physical_fingerprint,
      metadata: { local_bluetooth_discovery: true, local_branch_id: "branch-test" },
    });
    expect(getInventory).toHaveBeenCalledTimes(2);
    expect(openSettings).not.toHaveBeenCalled();
  });

  it("rejects phones, unverified devices, placeholder addresses and duplicate observations", () => {
    stubInventory([
      printer, printer,
      { ...printer, printer_name_hint: false },
      { ...printer, address: "00:00:00:00:00:00", physical_fingerprint: "bluetooth:mac:00:00:00:00:00:00" },
      { ...printer, physical_fingerprint: "wrong" },
      { ...printer, native_transport_candidate: false },
    ]);
    expect(readPairedBluetoothPrinters("POS-118", "branch-test")).toHaveLength(1);
  });

  it("does not represent disabled Bluetooth or missing permission as paired", () => {
    stubInventory([printer], { enabled: false });
    expect(readPairedBluetoothPrinters("POS-118", "branch-test")).toEqual([]);
    stubInventory([printer], { permission: false });
    expect(readPairedBluetoothPrinters("POS-118", "branch-test")).toEqual([]);
  });

  it("matches a saved older fingerprint by normalized verified MAC, not by name", () => {
    stubInventory([printer]);
    const [local] = readPairedBluetoothPrinters("POS-118", "branch-test");
    const saved = { ...local, printer_profile_id: "existing-profile", device_fingerprint: "bluetooth:phomark:jhp-a1:glprinter", bluetooth_profile_fingerprint: printer.physical_fingerprint };
    expect(isSameBluetoothProfile(saved, local)).toBe(true);
    expect(isSameBluetoothProfile({ ...saved, bluetooth_profile_fingerprint: "bluetooth:mac:11:22:33:44:55:66" }, local)).toBe(false);
    expect(isSameBluetoothProfile({ ...saved, printer_profile_id: null }, local)).toBe(false);
    expect(isSameBluetoothProfile({ ...saved, connection_mode: "usb" }, local)).toBe(false);
  });
});
