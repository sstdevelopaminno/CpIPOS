/** Client runtime is a routing preference, not an authorization credential. */
export type OpticalPrintRuntime = "android" | "windows";
export function exactBondedBluetoothAddress(fingerprint: unknown): string | null {
  if (typeof fingerprint !== "string") return null;
  const match = /^bluetooth:mac:((?:[0-9a-f]{2}:){5}[0-9a-f]{2}|[0-9a-f]{12})$/i.exec(fingerprint.trim());
  if (!match) return null;
  const compact = match[1].replace(/:/g, "").toLowerCase();
  if (["000000000000", "020000000000", "ffffffffffff"].includes(compact)) return null;
  return compact.match(/.{2}/g)!.join(":").toUpperCase();
}
export function opticalRuntimeFromHeader(value: string | null): OpticalPrintRuntime | null {
  return value === "android" || value === "windows" ? value : null;
}
export function opticalPrintRuntimeHeaders(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const w = window as unknown as { CpiposPrint?: unknown; CpiposMdm?: unknown; CpIPOSWindowsRuntime?: unknown };
  if (w.CpIPOSWindowsRuntime && !w.CpiposPrint && !w.CpiposMdm) return { "X-Optical-Print-Runtime": "windows" };
  if (!w.CpIPOSWindowsRuntime && (w.CpiposPrint || w.CpiposMdm)) return { "X-Optical-Print-Runtime": "android" };
  return {};
}
export function selectOpticalRuntimeRoutes<T extends { printer: { metadata?: unknown; connection_type?: string } }>(
  routes: T[], runtime: OpticalPrintRuntime | null
): T[] {
  if (!runtime) return routes;
  return routes.filter(({ printer }) => {
    const metadata = printer.metadata && typeof printer.metadata === "object"
      ? printer.metadata as Record<string, unknown> : {};
    const windows = metadata.target_runtime === "windows_native";
    // Network printers without a platform binding are shared transports.
    // A Windows-bound profile still belongs exclusively to Windows.
    if (windows) return runtime === "windows";
    if (printer.connection_type === "NETWORK_ESC_POS" || printer.connection_type === "STAR_WEBPRNT") return true;
    return runtime === "android";
  });
}
