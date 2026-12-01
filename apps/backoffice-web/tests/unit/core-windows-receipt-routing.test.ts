import {describe,expect,it,vi} from "vitest";
import {readFileSync} from "node:fs";
vi.mock("server-only",()=>({}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:vi.fn(),getSupabaseServiceClient:vi.fn()}));
import {selectCoreWindowsReceiptRoute,mapCoreWindowsKitchenRoutes,isCoreWindowsLocalAlias,selectCoreWindowsShiftRoute} from "@/lib/printing/windows-core-print-scope";
import type {ResolvedPrinterRoute} from "@/lib/printing/printer-routing-service";
import {renderReceiptHtml} from "@/lib/printing/receipt-html-template";
const scope={deviceCode:"POS001",selectedPrinter:"Xprinter XP-80(Copy 2)"};
const route=(id:string,meta:Record<string,unknown>,copies=1)=>({printer:{id,enabled:true,printer_role:"receipt",paper_width_mm:80,metadata:meta},printerDeviceId:id,runtimeDeviceCode:null,purpose:"receipt",zoneKey:"",copies,isDefault:false,source:"assignment"}) as unknown as ResolvedPrinterRoute;
const bound=route("windows-agent",{target_runtime:"windows_native",windows_device_code:"POS001"});
const unbound=route("legacy-alias",{});
describe("core Windows printer route isolation",()=>{
 it("reproduces the two-route 339169 case and returns only one authorized route",()=>{
  expect(selectCoreWindowsReceiptRoute([unbound,bound],scope)).toEqual([bound]);
  expect(selectCoreWindowsReceiptRoute([bound,bound],scope)).toEqual([bound]);
 });
 it("rejects unbound, other device and ambiguous Windows profiles instead of sending copies",()=>{
  expect(()=>selectCoreWindowsReceiptRoute([unbound],scope)).toThrow("windows_core_receipt_route_unassigned");
  expect(()=>selectCoreWindowsReceiptRoute([route("other",{target_runtime:"windows_native",windows_device_code:"POS002"})],scope)).toThrow("windows_core_receipt_route_unassigned");
  expect(()=>selectCoreWindowsReceiptRoute([bound,route("second",{target_runtime:"windows_native",windows_device_code:"POS001"})],scope)).toThrow("windows_core_receipt_route_ambiguous");
 });
 it("maps a kitchen zone only when the local assignment names the exact selected printer",()=>{
  const local={...unbound,purpose:"kitchen" as const,zoneKey:"K1",printer:{...unbound.printer,printer_name:scope.selectedPrinter,connection_type:"LOCAL_BRIDGE" as const}};
  expect(isCoreWindowsLocalAlias(local,scope)).toBe(true);
  const result=mapCoreWindowsKitchenRoutes([local],scope,[bound]);
  expect(result).toHaveLength(1);
  expect(result[0].printer.id).toBe(bound.printer.id);
  expect(result[0].purpose).toBe("kitchen");
  expect(result[0].zoneKey).toBe("K1");
  expect(result[0].runtimeDeviceCode).toBe("POS001");
  const wrong={...local,printer:{...local.printer,printer_name:"Other printer"}};
  expect(()=>mapCoreWindowsKitchenRoutes([wrong],scope,[bound])).toThrow("windows_core_kitchen_route_unassigned");
 });
 it("preserves explicitly routed network kitchen stations",()=>{
  const network={...unbound,purpose:"kitchen" as const,zoneKey:"K2",printer:{...unbound.printer,connection_type:"NETWORK_ESC_POS" as ResolvedPrinterRoute["printer"]["connection_type"]}};
  expect(mapCoreWindowsKitchenRoutes([network],scope,[bound])).toEqual([network]);
 });
 it("validates session-scoped QR route, job metadata and wake order",()=>{
  const read=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
  const service=read("lib/printing/print-service.ts");
  expect(service).toContain("selectCoreWindowsReceiptRoute(routes,input.windowsCore)");
  expect(service).toContain("html_paper_width_mm: paper");
  expect(service).toContain("input.windowsCore?printer.paper_width_mm:58");
  const api=read("app/api/pos/receipts/bluetooth/route.ts");
  expect(api).toContain("loadCoreWindowsPrintScope(session)");
  const ui=read("components/pos/table-qr-order-modal.tsx");
  expect(ui.indexOf("if (nativePrintAccepted)")).toBeLessThan(ui.indexOf('new Event("cpi-windows-print-agent-wake")'));
  const payment=read("app/api/pos/payments/route.ts");
  expect(payment).toContain("paid_at_iso:orderRow.payment_completed_at");
  expect(payment).toContain("row.name?.trim()");
 });
 it("prefers an explicitly bound shift report target and never picks the first legacy row",()=>{
  const report={...bound,purpose:"shift_report" as const,printer:{...bound.printer,id:"report",printer_role:"report" as const}};
  const foreign={...report,printer:{...report.printer,id:"other",metadata:{target_runtime:"windows_native",windows_device_code:"POS002"}}};
  expect(selectCoreWindowsShiftRoute([unbound,foreign,bound],scope)).toEqual([bound]);
  expect(selectCoreWindowsShiftRoute([unbound,bound,report],scope)).toEqual([report]);
  expect(selectCoreWindowsShiftRoute([unbound,foreign],scope)).toEqual([]);
  const network={...report,printer:{...report.printer,id:"network-report",metadata:{},connection_type:"NETWORK_ESC_POS" as ResolvedPrinterRoute["printer"]["connection_type"]}};
  expect(selectCoreWindowsShiftRoute([network,bound],scope)).toEqual([network]);
  expect(()=>selectCoreWindowsShiftRoute([network,report],scope)).toThrow("windows_core_shift_route_ambiguous");
  expect(()=>selectCoreWindowsShiftRoute([bound,{...bound,printer:{...bound.printer,id:"second"}}],scope)).toThrow("windows_core_shift_route_ambiguous");
  const read=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
  const routed=read("lib/printing/routed-print-service.ts");
  const shift=routed.slice(routed.indexOf("export async function queueRoutedShiftReport("));
  expect(shift.indexOf("selectCoreWindowsShiftRoute(routes,windowsCore)")).toBeLessThan(shift.indexOf("args.autoFirst ? routes.slice(0, 1) : routes"));
  for(const route of ["open","close","[shiftId]/print"])expect(read("app/api/pos/shifts/"+route+"/route.ts")).toContain("session:scope.session");
 });
 it("keeps explicitly configured copies on the verified target",()=>{
  const configured=route("one",{target_runtime:"windows_native",windows_device_code:"POS001"},2);
  expect(selectCoreWindowsReceiptRoute([unbound,configured],scope)[0].copies).toBe(2);
 });
 it("isolates authenticated session and main packages before applying the new layout",()=>{
  const s=readFileSync(new URL("../../src/lib/printing/windows-core-print-scope.ts",import.meta.url),"utf8");
  expect(s).toContain('.eq("pos_session_id",session.id)');
  expect(s).toContain('.eq("pos_device_id",session.device_id)');
  expect(s).toContain('new Set(["starter","growth","business"])');
  const input={paperWidthMm:80 as const,storeName:"Shop",branchName:"Branch",sellerName:"Cashier",orderNo:"TEST-001",paidAtIso:"2026-12-01T00:00:00Z",items:[{name:"Product",quantity:2,unitPrice:70,lineTotal:140}],discountAmount:0,totalAmount:140,paymentMethod:"cash"};
  const normal=renderReceiptHtml(input),core=renderReceiptHtml({...input,coreWindowsThermal:true,thermalPrintableWidthMm:62,thermalOffsetMm:-6});
  expect(core).toContain("width: 62mm; margin: 0 0 0 3mm;");
  expect(normal).toContain("width: 56mm; margin: 0 0 0 1mm;");
  expect(core).toContain("140.00");
  expect(core).toContain("padding-inline:1.5mm");
  expect(core).toContain("grid-template-columns:minmax(0,44%) minmax(0,1fr)");
  expect(normal).not.toContain("padding-inline:1.5mm");
  expect(renderReceiptHtml({...input,coreWindowsThermal:true,thermalPrintableWidthMm:68,thermalOffsetMm:-6})).toContain("width: 68mm; margin: 0 0 0 0mm;");
  const narrow={...input,paperWidthMm:58 as const};
  expect(renderReceiptHtml(narrow)).toContain("width: 45mm; margin: 0 0 0 1mm;");
  expect(renderReceiptHtml({...narrow,coreWindowsThermal:true})).toContain("width: 48mm; margin: 0 0 0 5mm;");
  expect(renderReceiptHtml({...input,coreWindowsThermal:true})).toContain("width: 68mm; margin: 0 0 0 6mm;");
  const rw={...input,retailWholesaleThermal:true,thermalPrintableWidthMm:62,thermalOffsetMm:-6};
  expect(renderReceiptHtml({...rw,coreWindowsThermal:true})).toBe(renderReceiptHtml(rw));
  const recycling={...input,compactRecycling:true,centerThermalContent:true,thermalPrintableWidthMm:62,thermalOffsetMm:-6};
  expect(renderReceiptHtml({...recycling,coreWindowsThermal:true})).toBe(renderReceiptHtml(recycling));
 });
});
