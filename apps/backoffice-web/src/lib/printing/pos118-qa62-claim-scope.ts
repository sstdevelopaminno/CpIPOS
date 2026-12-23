/** One authenticated agent and one physically confirmed printer. Not client-selected. */
export const POS118_QA62_CLAIM_PATH = "/api/print-agent/v1/jobs/claim-pos118-qa62";
export const POS118_QA62_CLAIM_SCOPE = "pos118-single-glprinter-qa62";
export const POS118_QA62_AGENT = {
  id: "70ca36ea-cdd6-4b8d-9e9c-bd1f3491fcdd",
  tenant_id: "81c69db0-930a-4312-9319-80fcf61b4449",
  branch_id: "98845064-c288-42ad-bf7c-80185e40c90b",
  device_code: "POS-118",
} as const;
export const POS118_QA62_PRINTER_ID = "684da171-58d4-40b8-a298-74bc14676693";
const MAC = "AB:0A:8B:7E:2E:6D";

type Identity = { id: string; tenant_id: string; branch_id: string; device_code: string; metadata?: Record<string, unknown> | null };
type Printer = { id: string; enabled: boolean; connection_type: string; paper_width_mm: number; metadata: Record<string, unknown> | null };
const normalized = (value: unknown) => typeof value === "string" ? value.trim().toUpperCase() : "";

export function isPos118Qa62ClaimAgent(agent: Identity): boolean {
  return agent.id === POS118_QA62_AGENT.id && agent.tenant_id === POS118_QA62_AGENT.tenant_id &&
    agent.branch_id === POS118_QA62_AGENT.branch_id && agent.device_code === POS118_QA62_AGENT.device_code &&
    agent.metadata?.runtime === "android_native_print_agent";
}

export function isPos118Qa62ClaimPrinter(printer: Printer): boolean {
  const metadata = printer.metadata ?? {};
  const alias = normalized(metadata.bluetooth_mac);
  return printer.id === POS118_QA62_PRINTER_ID && printer.enabled === true &&
    printer.connection_type === "BLUETOOTH_BRIDGE" && printer.paper_width_mm === 80 &&
    metadata.transport_mode === "bluetooth" && normalized(metadata.bluetooth_address) === MAC &&
    (metadata.bluetooth_mac == null || (typeof metadata.bluetooth_mac === "string" && (alias === "" || alias === MAC))) && metadata.qa_only !== true;
}
