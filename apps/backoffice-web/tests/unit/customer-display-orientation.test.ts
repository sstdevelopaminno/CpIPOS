import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {customerDisplayOrientationCookie,customerDisplayOrientationCookieValue,readCustomerDisplayOrientation,parseCustomerDisplayOrientation} from "../../src/lib/customer-display-orientation";
const source=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
describe("terminal-scoped Customer Display orientation",()=>{
 const scope={tenantId:"tenant-a",branchId:"branch-a",id:"device-a",code:"POS-01"};
 it("validates orientation and isolates preferences across terminals, tenants and branches",()=>{
  const key=customerDisplayOrientationCookie(scope)!;
  const header=key+"=portrait-left; unrelated=landscape";
  expect(readCustomerDisplayOrientation(header,key)).toBe("portrait-left");
  for(const other of [{...scope,tenantId:"tenant-b"},{...scope,branchId:"branch-b"},{...scope,id:"device-b"}])expect(readCustomerDisplayOrientation(header,customerDisplayOrientationCookie(other))).toBe("auto");
  expect(customerDisplayOrientationCookie({...scope,id:null,code:null})).toBeNull();
  expect(parseCustomerDisplayOrientation("unknown")).toBe("auto");
  expect(customerDisplayOrientationCookieValue(key,"portrait",true)).toContain("Path=/; Max-Age=31536000; SameSite=Lax; Secure");
 });
 it("reads only the authenticated terminal cookie on the existing native state endpoint",()=>{
  const s=source("app/api/pos/customer-display/v2/native-state/route.ts");
  expect(s).toContain("tenantId:scope.session.tenant_id,branchId:scope.session.branch_id,id:deviceId,code:deviceCode");
  expect(s).toContain('requirePermission(scope, "sale:create")');
  expect(s).toContain('"customer_facing_display"');
  expect(s).toContain('"private, no-store"');
  expect(source("components/pos/pos-customer-display-v2-native.tsx")).toContain("parseCustomerDisplayOrientation(body.data?.orientation)");
 });
 it("rotates only the second display renderer with matching portrait layouts",()=>{
  const s=source("components/pos/customer-display-orientation-frame.tsx");
  expect(s).toContain("rotate(90deg)");expect(s).toContain("rotate(-90deg)");
  expect(s).toContain("width:100dvh;height:100vw");
  expect(s).not.toContain(".cdv2-layout");
  expect(source("components/pos/pos-customer-display-v2-screen.tsx")).toContain("grid-template-rows:auto minmax(0,1fr) auto");
  expect(s).toContain("cdv2-oriented-surface");
 });
 it("shows two simulated screens and never mounts a second cashier or publishes demo sales",()=>{
  const s=source("components/pos/pos-customer-display-v2-setup.tsx");
  expect(s).toContain("ดูวิว 2 จอ");expect(s).toContain("บันทึกแนวจอที่ 2");
  expect(s).toContain("/visual-review/customer-display-v2?");
  expect(s).not.toContain("/api/pos/customer-display/v2/publish");
  expect(s).not.toContain("PosLegacySalesContent");
  const demo=source("components/pos/pos-customer-display-v2-auto-review.tsx");
  expect(demo).toContain("CustomerDisplayOrientationFrame");
  expect(demo).not.toContain("fetch(");
  expect(demo).toContain("payment_qr_url: null");
 });
});
