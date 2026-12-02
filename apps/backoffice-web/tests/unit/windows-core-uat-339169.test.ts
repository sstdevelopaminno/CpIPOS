import {describe,it,expect,vi} from "vitest";
import {readFileSync} from "node:fs";
vi.mock("server-only",()=>({}));
vi.mock("@/lib/supabase-admin",()=>({getPrimarySupabaseServiceClient:vi.fn(),getSupabaseServiceClient:vi.fn()}));
import {supportsCoreWindowsWarmRenderer} from "@/lib/printing/windows-core-print-scope";
const read=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
describe("339169 Windows UAT regressions",()=>{
 it("removes contradictory QR paper declarations before the first-match native bridge parses them",()=>{
  const source=read("lib/printing/print-service.ts");
  expect(source).toContain('normalizedHtml.replace(/@page\\s*\\{[^}]*\\}/gi,"")');
  const html='<head><style>@page{size:58mm auto;margin:0}body{width:58mm}</style></head>';
  const fixed=html.replace(/@page\s*\{[^}]*\}/gi,"").replace("</head>","<style>@page{size:80mm auto;margin:0}</style></head>");
  expect(fixed.match(/@page\s*\{[^}]*?\bsize\s*:\s*(58|80)\s*mm/i)?.[1]).toBe("80");
  expect(fixed.match(/@page/g)).toHaveLength(1);
 });
 it("constrains nested cart flex height and wakes after committed kitchen mutations",()=>{
  const sale=read("components/pos/pos-sales-module.tsx");
  expect(sale).toContain('min-w-0 min-h-0 flex flex-col overflow-hidden');
  expect(sale).not.toContain("encodeURIComponent(job.signature).slice(0, 120)");
  expect(sale).toContain("dineInMutationNamespaceRef.current ??= crypto.randomUUID()");
  expect(sale).toContain("${dineInMutationNamespaceRef.current}-${job.cashierMutationVersion}");
  expect(sale).toContain("nextJob.cashierMutationVersion>job.cashierMutationVersion");
  expect(sale).toContain("{...nextJob,activeOrder:syncedOrder}");
  expect(sale).toContain("body?.data?.kitchen_sent===true");
  expect(sale).toContain('requestUrl.includes("/kitchen-dispatch")');
 });
 it("overlaps startup reads but never bypasses fresh entitlement checks",()=>{
  const src=read("components/pos/pos-initial-sales-mode-controller.tsx");
  expect(src.indexOf("const profileTask=")).toBeLessThan(src.indexOf("const payload = await readFreshStartupFeatures"));
  expect(src.indexOf("const orderTask=")).toBeLessThan(src.indexOf("const payload = await readFreshStartupFeatures"));
  expect(src).toContain('if (!payload?.data) return fail("POS-START-FEATURES")');
  expect(src).toContain("authorizedGrants[preferredControl]");
  expect(src).toContain("controller.abort()");
 });
 it("preserves exact authenticated session in QR confirmation and reports real dispatch outcome",()=>{
  const route=read("app/api/pos/tables/[tableId]/qr-orders/route.ts");
  expect(route).toContain("session.tenant_id!==auth.tenantId||session.branch_id!==auth.branchId");
  expect(route).toContain("kitchen_sent: result.kitchen_sent");
  expect(route).not.toContain("kitchen_sent: policy.effective.kitchen_auto_send_enabled");
  const service=read("lib/table-qr-ordering.ts");
  expect(service).toContain("actorRole: \"staff\",session:args.session");
 });
 it("prewarms supported core bridge only with verified session and honors opt-out",()=>{
  expect(supportsCoreWindowsWarmRenderer("cpipos-windows-native-bridge-0.2.6")).toBe(true);
  expect(supportsCoreWindowsWarmRenderer("cpipos-windows-native-bridge-0.2.5")).toBe(false);
  expect(supportsCoreWindowsWarmRenderer("android-pos-webview-mdm-lite")).toBe(false);
  const route=read("app/api/pos/windows-print/agent/route.ts");
  expect(route).toContain("health.data?.pos_session_id===session.id");
  expect(route).toContain("coreWindowsRendererHint(session.tenant_id)");
  expect(route).toContain("meta.windows_html_fast_renderer!==false");
  const profiles=read("lib/printing/windows-thermal-profile-service.ts");
  expect(profiles).toContain("printerName:physical");
  expect(profiles).toContain('getPrimarySupabaseServiceClient()');
  expect(profiles).toContain('.eq("tenant_id",session.tenant_id)');
  expect(profiles).toContain('.eq("branch_id",session.branch_id)');
  expect(profiles).toContain('.eq("pos_device_id",session.device_id)');
  expect(profiles).toContain('.eq("pos_session_id",session.id)');
  expect(profiles).toContain('.eq("metadata->>windows_device_code",session.device_code)');
  expect(profiles).toContain('peripheral.selected_printer_valid!==true');
  expect(profiles).toContain('Date.now()-Date.parse(health.data.last_seen_at)>180_000');
  expect(profiles).toContain('candidates.length!==1');
  expect(profiles).toContain('meta.windows_html_fast_renderer!==false&&supportsCoreWindowsWarmRenderer(core?.runtimeVersion)');
  expect(profiles).not.toContain("printerName:core?.selectedPrinter??p.printer_name");
 });
});
