import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {mobileCountPath,mobileCountUrl,mobileCountScopeAllowed} from "@/lib/retail-wholesale/mobile-count-policy";
const branch="00000000-0000-4000-8000-000000000011";
const other="00000000-0000-4000-8000-000000000012";
const base={requestedBranch:branch,sessionBranch:branch,role:"owner",mode:"retail_wholesale",enabled:true};
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("RW authenticated mobile count entry",()=>{
 it("uses a fixed production origin and non-secret branch locator",()=>{
  expect(mobileCountPath(branch)).toBe("/preview/pos/stock/count?branch_id="+branch);
  expect(mobileCountUrl(branch)).toBe("https://pos.cuttingpointinnovation.com/preview/pos/stock/count?branch_id="+branch);
  expect(()=>mobileCountPath("https://attacker.invalid")).toThrow("RW_INVALID_BRANCH");
 });
 it("denies branch mismatch, role fallback, unsupported mode, repeated params and disabled feature",()=>{
  expect(mobileCountScopeAllowed(base)).toBe(true);
  expect(mobileCountScopeAllowed({...base,role:"manager"})).toBe(true);
  for(const patch of [{requestedBranch:other},{requestedBranch:[branch,other]},{requestedBranch:undefined},{role:"staff"},{role:"warehouse_staff"},{role:"accountant"},{role:"kitchen"},{role:"it_admin"},{mode:"recycling"},{mode:"mixed"},{enabled:false}])expect(mobileCountScopeAllowed({...base,...patch})).toBe(false);
 });
 it("applies authorization both at QR entry and direct stock route",()=>{
  const entry=read("app/preview/pos/stock/count/page.tsx");
  const stock=read("app/preview/pos/stock/page.tsx");
  expect(entry).toContain('requirePosPagePermission("inventory:view")');
  expect(entry).toContain("mobileCountScopeAllowed");
  expect(entry).toContain("strictWrite:true");
  expect(stock).toContain("if(mobileCount&&!mobileCountScopeAllowed");
  expect(stock).toContain("rwBranchStockEnabled&&!rwDataWarning&&canManageCatalog&&selectedBranchId===scope.session.branch_id");
 });
 it("keeps the mobile stock entry visible to catalog managers without issuing a QR while unavailable",()=>{
  const stock=read("app/preview/pos/stock/page.tsx");
  const qr=read("components/pos-preview/rw-mobile-count-qr.tsx");
  expect(stock).toContain("!warehouseView&&retailWholesale&&canManageCatalog&&<RwMobileCountQr");
  expect(stock).toContain("unavailableReason={selectedBranchId!==scope.session.branch_id?");
  expect(stock).toContain("!mobileEnabled?");
  expect(stock).toContain("!rwBranchStockEnabled?");
  const dialog=read("components/pos-preview/rw-mobile-count-qr-dialog.tsx");
  expect(dialog).toContain("สแกน QR จัดการสต๊อกผ่านมือถือ");
  expect(dialog).toContain("aria-haspopup=\"dialog\"");
  expect(dialog).toContain(".showModal()");
  expect(dialog).toContain("onClose={()=>trigger.current?.focus()}");
  expect(dialog).toContain("const ready=!unavailableReason&&!!qrImage&&!!url");
  expect(stock).toContain("rw-stock-header-actions flex min-w-0 flex-wrap");
  expect(qr).not.toContain("<details");
  expect(qr.indexOf("if(unavailableReason)return")).toBeLessThan(qr.indexOf("QRCode.toDataURL"));
  const unavailable=qr.slice(qr.indexOf("if(unavailableReason)return"),qr.indexOf("const standalone="));
  expect(unavailable).not.toContain("href=");
  expect(unavailable).not.toContain("<Image");
 });
 it("reuses existing authorized atomic stock writer and exact replay instead of a new public write API",()=>{
  const component=read("components/pos-preview/rw-branch-stock-adjustment.tsx");
  expect(component).toContain('fetchCatalogJson("/api/backoffice/rw-live-branch-stock/session"');
  expect(component).toContain("uncertain&&request.current?.fingerprint!==fingerprint");
  expect(component).toContain("requestId:currentRequest.id");
  expect(component).toContain("submit(pending.command)");
  expect(component).toContain("const currentRequest=request.current");
  expect(component).toContain("rwStockSearch(products,value)");
  expect(component).toContain("if(found.exact)choose(found.exact)");
 });
});
