import { describe, expect, it } from "vitest";
import { printerMdmAutoRegistryTestables } from "@/lib/printing/printer-mdm-auto-registry";

const { modernPrinterAutoEligible, extractCandidates, inferPaperWidth } = printerMdmAutoRegistryTestables;

function autoSetupPayload() {
  return {
    runtime_capabilities: {
      schema_version: 4,
      updates: { channel: "modern", managed_notice: true, silent_install: false, forced_update: false },
      printer: {
        target_probe: true,
        one_time_verification_print: true,
        explicit_assignment_first: true,
        bluetooth_exact_bonded_verification: true,
        auto_setup: true,
        automatic_reassignment: false,
        assignment_protection: "preserve_existing_or_require_confirmation"
      }
    },
    printer: {
      inventory: {
        usb: {
          devices: [
            {
              vendor_id: 1048,
              product_id: 20497,
              product_name: "GLPrinter80",
              manufacturer_name: "printer",
              serial_number: "18E1D0005C21",
              device_name: "/dev/bus/usb/001/012",
              has_permission: true,
              native_transport_candidate: true,
              safe_autobind_candidate: true,
              physical_fingerprint: "usb:vid0418:pid5011:serial:18e1d0005c21",
              physical_fingerprint_stability: "stable"
            },
            {
              vendor_id: 3034,
              product_id: 33107,
              product_name: "USB 10/100/1000 LAN",
              manufacturer_name: "Realtek",
              has_permission: false,
              native_transport_candidate: true,
              safe_autobind_candidate: false,
              physical_fingerprint: "usb:vid0bda:pid8153:path:dev_bus_usb_002_004",
              physical_fingerprint_stability: "session_scoped"
            }
          ]
        },
        bluetooth: {
          supported: true,
          enabled: true,
          connect_permission_granted: true,
          bonded_devices: [
            {
              name: "GEMAUDIO M200",
              address: "8C:92:AB:16:18:25",
              spp_uuid_present: true,
              printer_name_hint: false,
              physical_fingerprint: "bluetooth:mac:8c92ab161825",
              physical_fingerprint_stability: "stable"
            },
            {
              name: "Inner Printer",
              address: "00:01:02:03:0A:0B",
              spp_uuid_present: false,
              printer_name_hint: true,
              physical_fingerprint: "bluetooth:mac:000102030a0b",
              physical_fingerprint_stability: "stable"
            }
          ]
        }
      }
    }
  };
}

describe("printer MDM auto registry policy", () => {
  it("rejects legacy and pre-auto-setup Modern runtimes", () => {
    expect(modernPrinterAutoEligible({ app: { version_name: "1.0.12" } })).toBe(false);
    const phaseB = autoSetupPayload();
    phaseB.runtime_capabilities.printer.auto_setup = false;
    expect(modernPrinterAutoEligible(phaseB)).toBe(false);
  });

  it("rejects any runtime that permits automatic reassignment", () => {
    const payload = autoSetupPayload();
    payload.runtime_capabilities.printer.automatic_reassignment = true;
    expect(modernPrinterAutoEligible(payload)).toBe(false);
  });

  it("selects only physical printer candidates and supports exact bonded Inner Printer verification", () => {
    const candidates = extractCandidates(autoSetupPayload());
    expect(candidates.map((candidate) => candidate.fingerprint)).toEqual([
      "usb:vid0418:pid5011:serial:18e1d0005c21",
      "bluetooth:mac:000102030a0b"
    ]);
    expect(candidates[0]).toMatchObject({ mode: "usb", status: "online", verificationSupportedNow: true, paperWidthMm: 80 });
    expect(candidates[1]).toMatchObject({ mode: "bluetooth", status: "online", verificationSupportedNow: true });
  });

  it("never treats an SPP-capable audio device as an automatic printer candidate", () => {
    const candidates = extractCandidates(autoSetupPayload());
    expect(candidates.some((candidate) => candidate.fingerprint === "bluetooth:mac:8c92ab161825")).toBe(false);
  });

  it("does not claim Bluetooth exact-bonded verification when capability is not advertised", () => {
    const payload = autoSetupPayload();
    payload.runtime_capabilities.printer.bluetooth_exact_bonded_verification = false;
    const inner = extractCandidates(payload).find((candidate) => candidate.mode === "bluetooth");
    expect(inner).toMatchObject({ verificationSupportedNow: false });
  });

  function legacyBondedPayload(overrides: Record<string, unknown> = {}) {
    const payload = autoSetupPayload();
    const row = {
      name: "GLPrinter",
      address: "10:20:30:40:50:60",
      physical_fingerprint: "bluetooth:mac:10:20:30:40:50:60",
      printer_name_hint: true,
      native_transport_candidate: true,
      ...overrides
    };
    return {
      ...payload,
      printer: { inventory: {
        ...payload.printer.inventory,
        bluetooth: { ...payload.printer.inventory.bluetooth, bonded_devices: [row] }
      } }
    };
  }

  it("discovers exact older bonded inventory without automatically printing or routing", () => {
    const candidate = extractCandidates(legacyBondedPayload()).find((row) => row.mode === "bluetooth");
    expect(candidate).toMatchObject({
      fingerprint: "bluetooth:mac:10:20:30:40:50:60",
      displayName: "GLPrinter",
      status: "needs_check",
      verificationSupportedNow: false,
      capabilities: { legacy_bonded_discovery_only: true }
    });
  });

  it.each([
    { physical_fingerprint_stability: "session_scoped" },
    { physical_fingerprint_stability: null },
    { physical_fingerprint: "bluetooth:mac:10:20:30:40:50:61" },
    { address: "invalid" },
    { address: "02:00:00:00:00:00", physical_fingerprint: "bluetooth:mac:02:00:00:00:00:00" },
    { printer_name_hint: false, spp_uuid_present: true },
    { native_transport_candidate: false }
  ])("rejects incomplete or unsafe older bonded evidence: %j", (overrides) => {
    expect(extractCandidates(legacyBondedPayload(overrides)).some((row) => row.mode === "bluetooth")).toBe(false);
  });

  it("requires permission, Bluetooth enabled and exact-bonded capability for the older payload", () => {
    const noPermission = legacyBondedPayload();
    noPermission.printer.inventory.bluetooth.connect_permission_granted = false;
    const disabled = legacyBondedPayload();
    disabled.printer.inventory.bluetooth.enabled = false;
    const noCapability = legacyBondedPayload();
    noCapability.runtime_capabilities.printer.bluetooth_exact_bonded_verification = false;
    for (const payload of [noPermission, disabled, noCapability]) {
      expect(extractCandidates(payload).some((row) => row.mode === "bluetooth")).toBe(false);
    }
  });

  it("infers 58mm only from explicit 58 evidence", () => {
    expect(inferPaperWidth("XP-58")).toBe(58);
    expect(inferPaperWidth("GLPrinter80")).toBe(80);
    expect(inferPaperWidth("Inner Printer")).toBe(80);
  });
});
