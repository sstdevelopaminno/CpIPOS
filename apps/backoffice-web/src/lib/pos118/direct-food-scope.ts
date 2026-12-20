export const POS118_DIRECT_SCOPE = {
  tenant_id: "81c69db0-930a-4312-9319-80fcf61b4449",
  branch_id: "98845064-c288-42ad-bf7c-80185e40c90b",
  device_code: "POS-118",
  device_id: "03af6b52-18e3-4a55-a480-8d10ba51d354",
} as const;
export function isPos118DirectScope(scope: {tenant_id?: string | null; branch_id?: string | null; device_code?: string | null; device_id?: string | null}) {
  return scope.tenant_id===POS118_DIRECT_SCOPE.tenant_id && scope.branch_id===POS118_DIRECT_SCOPE.branch_id &&
    scope.device_id===POS118_DIRECT_SCOPE.device_id && scope.device_code===POS118_DIRECT_SCOPE.device_code;
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value==="object" && !Array.isArray(value) ? value as Record<string,unknown> : {};
}
export function isPos118FoodPrintRoute(value: unknown): boolean {
  const route=record(value), printer=record(route.printer), m=record(printer.metadata);
  return route.source==="assignment" && printer.id==="02ee72c8-083f-4c6c-a101-2acddd6b5a5a" &&
    printer.tenant_id===POS118_DIRECT_SCOPE.tenant_id && printer.branch_id===POS118_DIRECT_SCOPE.branch_id &&
    route.printerDeviceId==="b9833c1f-9c4d-4563-9f55-bd8122e4831a" && route.runtimeDeviceCode==="POS-118" &&
    route.copies===1 && printer.printer_role==="receipt" && printer.enabled===true &&
    printer.connection_type==="BLUETOOTH_BRIDGE" && printer.paper_width_mm===80 &&
    m.bluetooth_address==="AB:0A:01:6C:49:AE" && (!m.bluetooth_mac || m.bluetooth_mac==="AB:0A:01:6C:49:AE") &&
    m.transport_mode==="bluetooth" && m.qa_only===true && m.qa55_live_receipt_enabled===true &&
    m.qa56_food_order_enabled===true && m.qa55_raster_mode==="group192-5ms-qa55" &&
    m.auto_cut===true && m.agent_device_code==="POS-118" && m.print_mode==="agent" &&
    m.server_direct_print!==true && m.process_on_server!==true;
}
export function foodJobCanBeReported(status: string) {
  return ["pending","printing","printed"].includes(status);
}
