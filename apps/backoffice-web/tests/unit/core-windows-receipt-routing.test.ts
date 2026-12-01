import {describe,expect,it,vi} from "vitest";
import {readFileSync} from "node:fs";
vi.mock("server-only",()=>({}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:vi.fn(),getSupabaseServiceClient:vi.fn()}));
import {selectCoreWindowsReceiptRoute} from "@/lib/printing/windows-core-print-scope";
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
  expect(core).toContain("62mm");
  expect(core).toContain("3mm");
  expect(core).toContain("140.00");
  expect(normal).not.toBe(core);
  expect(renderReceiptHtml({...input,compactRecycling:true,coreWindowsThermal:true})).toBe(renderReceiptHtml({...input,compactRecycling:true}));
 });
});
