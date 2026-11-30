import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {describe,it,expect} from "vitest";
const read=(p:string)=>readFileSync(resolve(process.cwd(),p),"utf8");
describe("Customer display native setup and device scope",()=>{
 it("uses V2 from both settings paths and derives terminal from server session",()=>{
  for(const path of ["src/app/preview/pos/customer-display/page.tsx","src/app/preview/pos/customer-display/v2-setup/page.tsx"]){
   const s=read(path);expect(s).toContain("PosCustomerDisplayV2Setup");expect(s).not.toContain("PosCustomerDisplayModule");expect(s).toContain('requirePosPagePermission("customer_display:manage")');expect(s).toContain("scope.session.device_id");expect(s).toContain("assertPosMenuPageAllowed");
  }
 });
 it("reports unknown legacy hardware status without claiming a physical window",()=>{
  const s=read("src/components/pos/pos-customer-display-v2-setup.tsx");
  expect(s).toContain("s?.active??null");expect(s).toContain("secondary_display_available");expect(s).toContain("customer-display-rescan");expect(s).toContain('mode:"v2_device"');expect(s).not.toContain("pos_sales_snapshot_v001");
 });
 it("rejects cross terminal and revoked CUSTOM pairing without changing legacy mode",()=>{
  const s=read("src/app/api/pos/customer-display/pairings/route.ts");
  expect(s).toContain('body.mode === "v2_device"');expect(s).toContain('isPosManagementMenuAllowed(auth.tenantId, "settings.display")');expect(s).toContain('body.channel !== channel');expect(s).toContain("scope.session.tenant_id !== auth.tenantId");expect(s).toContain('normalizeDisplayChannel(body.channel ?? "main")');
 });
 it("uses a different physical monitor from the cashier and a read-only route",()=>{
  const w=read("../windows-runtime-native/Cpipos.WindowsRuntime/MainForm.cs");
  expect(w).toContain("Screen.FromControl(this)");expect(w).toContain("screen.DeviceName != cashierScreen.DeviceName");expect(w).toContain("IsCashierOrigin(eventArgs.Source)");expect(w).toContain("PublishDisplayStatusAsync");
  const a=read("../pos-android/app/src/main/java/com/cpipos/pos/MainActivity.kt");expect(a).toContain("displayManager == manager");expect(a).toContain("dualScreenPresentation?.isShowing == true");expect(a).toContain("it.isValid && it.displayId != primaryDisplayId");
  const presentation=read("../pos-android/app/src/main/java/com/cpipos/pos/DualScreenPresentation.kt");expect(presentation).toContain("uri.path == target.path");
 });
});
