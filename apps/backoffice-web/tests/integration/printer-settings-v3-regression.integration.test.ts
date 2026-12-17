import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string) {
  return readFileSync(path, "utf8");
}

describe("printer settings v3 regression coverage", () => {
  it("uses the current v3 printer settings UI on every customer entry point", () => {
    const moduleSource = source("src/components/backoffice/printers-module.tsx");
    const settingsPage = source("src/app/(backoffice)/backoffice/settings/printers/page.tsx");
    expect(moduleSource).toContain("PrinterConnectionManagerV3");
    expect(moduleSource).not.toContain("PrinterConnectionManagerV2");
    expect(settingsPage).toContain("PrinterConnectionManagerV3");
    expect(settingsPage).not.toContain("PrinterConnectionManagerV2");
  });

  it("discovers every transport declared by a native print agent", () => {
    const discoverySource = source("src/app/api/backoffice/printers/discover/route.ts");
    expect(discoverySource).toContain("metadata.transports ?? metadata.supported_transports");
    expect(discoverySource).toContain('["lan", "usb", "bluetooth"]');
    expect(discoverySource).toContain("for (const agentMode of modes)");
    expect(discoverySource).toContain('id: `agent:${agent.id}:${agentMode}`');
  });

  it("keeps mixed cashier printers on receipt role before report or kitchen fallback", () => {
    const deviceRouteSource = source("src/app/api/backoffice/printers/devices/route.ts");
    const roleStart = deviceRouteSource.indexOf("function roleFor");
    const roleEnd = deviceRouteSource.indexOf("function connectionTypeFor", roleStart);
    const roleSource = deviceRouteSource.slice(roleStart, roleEnd);

    const receiptPriority = roleSource.indexOf('value === "receipt" || value === "cash_drawer"');
    const kitchenFallback = roleSource.indexOf('value === "kitchen" || value === "drink" || value === "bar"');
    const reportFallback = roleSource.indexOf('purposes.includes("shift_report")');

    expect(receiptPriority).toBeGreaterThanOrEqual(0);
    expect(kitchenFallback).toBeGreaterThan(receiptPriority);
    expect(reportFallback).toBeGreaterThan(kitchenFallback);
    expect(deviceRouteSource).not.toContain('bridge_url: mode === "lan" ? undefined : "browser-agent://web-serial"');
  });
  it("maps offline cash-drawer agent states to actionable responses without generic runtime error logging", () => {
    const drawerRoute = source("src/app/api/backoffice/printers/drawer-test/route.ts");
    expect(drawerRoute).toContain('message === "agent_missing"');
    expect(drawerRoute).toContain('message === "agent_inactive"');
    expect(drawerRoute).toContain('message === "agent_stale"');
    expect(drawerRoute).toContain('fail("print_agent_unavailable"');
    expect(drawerRoute).toContain('message === "printer_offline"');
  });

  it("fans out kitchen-zone routes instead of reducing them to one default printer", () => {
    const routingSource = source("src/lib/printing/printer-routing-service.ts");
    const selectionStart = routingSource.indexOf("function selectAssignmentRows");
    const selectionEnd = routingSource.indexOf("export async function resolvePrinterRoutes", selectionStart);
    const selectionSource = routingSource.slice(selectionStart, selectionEnd);

    expect(selectionSource).toContain('const canFanOut = args.purpose === "kitchen" || args.purpose === "drink" || args.purpose === "bar";');
    expect(selectionSource).toContain("if (!canFanOut)");
    expect(selectionSource).toContain("} else if (!assignments.some((assignment) => assignment.is_default)) {");
    expect(routingSource.replace(/\r\n/g, "\n")).toContain("purpose,\n      runtimeDeviceCode: args.runtimeDeviceCode");
  });
  it("preserves the existing Windows-native assignment when a user edits or renames a printer", () => {
    const route = source("src/app/api/backoffice/printers/devices/route.ts");
    const patch = route.slice(route.indexOf("export async function PATCH"));
    expect(patch).toContain('.eq("tenant_id", auth.tenantId!)');
    expect(patch).toContain('.eq("branch_id", auth.branchId!)');
    expect(patch).toContain('existingMetadata.target_runtime === "windows_native"');
    expect(route).toContain('body.metadata?.windows_print_render_mode === "native_text"');
    expect(patch).toContain('metadata: { ...existingMetadata, ...asRecord(body.metadata), target_runtime: "windows_native" }');
    expect(patch).toContain("resolvePrinterProfileMetadata(auth, metadataInput, mode, purposes, assignments)");
    expect(patch).toContain('windows_printer_transport_change_requires_new_profile');
  });

  it("exposes a bounded Windows-only thermal X-axis calibration slider without leaking profile metadata",()=>{
    const registry=source("src/lib/printing/printer-device-registry.ts");
    const ui=source("src/components/backoffice/printer-connection-manager-v3.tsx");
    const route=source("src/app/api/backoffice/printers/devices/route.ts");
    expect(registry).toContain('windows_native_printer: profileMetadata.target_runtime === "windows_native"');
    expect(registry).toContain('windows_receipt_offset_mm: Number.isFinite(offset)');
    expect(ui).toContain('editId && windowsNativeBound && mode === "usb"');
    expect(ui).toContain('id="windows-thermal-offset-mm" type="range" min="-6" max="6" step="0.5"');
    expect(ui).toContain('metadata:{windows_receipt_offset_mm:thermalOffsetMm,');
    expect(ui).toContain('windows_receipt_printable_mm:thermalPrintableMm');
    expect(route).toContain('windows_printer_printable_width_invalid');
    expect(route).toContain('windows_printer_offset_invalid');
    expect(route).toContain('!Number.isInteger(proposedOffset*2)');
  });

  it("routes Windows USB printers to their exact Windows agent, not Android POS001", () => {
    const route = source("src/app/api/backoffice/printers/devices/route.ts");
    expect(route).toContain('metadata.runtime === "windows_native_print_agent_v1"');
    expect(route).toContain('bridge_url: "native-agent://windows-pos"');
    expect(route).toContain("assigned_agent_ids: [agent.id]");
    expect(route).toContain('if (matches.length !== 1) throw new Error("windows_print_agent_binding_required")');
    expect(route).toContain("await resolvePrinterProfileMetadata(auth, bodyWithFingerprint, mode, purposes, assignments)");
    expect(route).toContain("await resolvePrinterProfileMetadata(auth, metadataInput, mode, purposes, assignments)");
  });

  it("preserves the verified MAC of an older Bluetooth profile when editing routing", () => {
    const route = source("src/app/api/backoffice/printers/devices/route.ts");
    expect(route).toContain("savedBluetoothAddress(existingMetadata)");
    expect(route).toContain("bluetooth_address: priorBondedAddress ?? storedBluetoothAddress");
    expect(route).toContain("bluetooth_name: clean(existingMetadata.bluetooth_name)");
    expect(route).toContain("bluetooth_printer_target_change_requires_new_profile");
    expect(route).toContain("exactUsbIdentity(buildFingerprint(body, mode))");
  });
  it("shows physical inventory separately from Android transport capabilities", () => {
    const ui = source("src/components/backoffice/printer-connection-manager-v3.tsx");
    expect(ui).toContain('device.status === "online" || device.metadata?.local_bluetooth_discovery === true');
    expect(ui).toContain("diagnosticsJson?.()");
    expect(ui).toContain("bridge.printerInventoryJson()");
    expect(ui).toContain('local_bluetooth_discovery: true');
    const route = source("src/app/api/backoffice/printers/devices/route.ts");
    expect(route).toContain("clean(body.runtime_device_code) !== auth.posDeviceCode");
    expect(route).toContain("savedBluetoothAddress(asRecord(profile.metadata)) === selectedMac");
    expect(ui).toContain("physicalCandidates.map");
    expect(ui).toContain('reported.runtime_device_code !== device.runtime_device_code');
    expect(ui).toContain("onClick={() => edit(device)}");
    expect(ui).toContain('item.source === "android_mdm" && item.mode !== "lan"');
    expect(ui).toContain('executeCommand?.("collect_diagnostics")');
    expect(ui).toContain("bridge.openBluetoothSettings()");
  });

});
