import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {resolvePosViewport} from "@/lib/viewport-hooks";
import {isMobileStockWorkspace,shouldBlockPosViewport} from "@/lib/retail-wholesale/mobile-workspace-viewport";
import {mobileCountScopeAllowed} from "@/lib/retail-wholesale/mobile-count-policy";
import {decodeMobileStockRecovery,mobileStockRecoveryKey} from "@/lib/retail-wholesale/mobile-stock-recovery";
const branch="00000000-0000-4000-8000-000000000011",other="00000000-0000-4000-8000-000000000012",tenant="00000000-0000-4000-8000-000000000001",actor="00000000-0000-4000-8000-000000000031";
const q=(extra="")=>new URLSearchParams("branch_id="+branch+extra);
const stock="/preview/pos/stock",entry=stock+"/count",mobile=q("&view=mobile-count");
const source=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("mobile stock viewport and original permissions",()=>{
 it.each([[320,568],[360,800],[392,740],[393,852],[430,932],[740,392],[844,390],[768,1024],[1024,768],[1366,768]])("isolates stock count at %i x %i",(width,height)=>{
  const v=resolvePosViewport({width,height});
  expect(shouldBlockPosViewport(entry,q(),v)).toBe(false);
  expect(shouldBlockPosViewport(stock,mobile,v)).toBe(false);
  for(const path of ["/preview/pos","/preview/pos/payment","/preview/pos/settings","/preview/pos/stock/custom","/preview/pos/recycling/stock"]){
   expect(shouldBlockPosViewport(path,mobile,v)).toBe(!(width>=height&&width>=768));
  }
  expect(shouldBlockPosViewport(stock,q(),v)).toBe(!(width>=height&&width>=768));
 });
 it("denies ambiguous routes and malformed QR",()=>{
  for(const [path,query] of [[stock,q("&view=mobile-count&view=bulk-add")],[stock,q("&view=mobile-count&branch_id="+other)],[entry,new URLSearchParams("branch_id=bad")],[entry+"/anything",q()],[stock,q("&view=bulk-add")]] as const)expect(isMobileStockWorkspace(path,query)).toBe(false);
  expect(isMobileStockWorkspace(stock,null)).toBe(false);
 });
 it("preserves server role, mode, branch and feature gate",()=>{
  const input={requestedBranch:branch,sessionBranch:branch,role:"owner",mode:"retail_wholesale",enabled:true};
  expect(mobileCountScopeAllowed(input)).toBe(true);
  for(const patch of [{role:"staff"},{role:"warehouse_staff"},{mode:"optical"},{requestedBranch:other},{enabled:false}])expect(mobileCountScopeAllowed({...input,...patch})).toBe(false);
  const page=source("app/preview/pos/stock/page.tsx"),api=source("app/api/backoffice/rw-live-branch-stock/session/route.ts");
  for(const marker of ["assertPosMenuPageAllowed","requirePosPagePermission","mobileCountScopeAllowed","rwBranchStockEnabled","mobileScope={{tenantId:scope.session.tenant_id,actorId:scope.session.user_id}}"])expect(page).toContain(marker);
  for(const marker of ["getPosApiAuthContext","requirePosApiFeature","rw_require_live_actor_v1","rwBranchStockReleaseAllowed","expectedActor!==a.userId","expectedTenant!==a.tenantId","rw_live_branch_stock_adjust_v1"])expect(api).toContain(marker);
 });
 it("keeps original request ID and branch in tab recovery",()=>{
  const command={branchId:branch,productId:"00000000-0000-4000-8000-000000000021",requestId:"00000000-0000-4000-8000-000000000041",kind:"count_adjustment",delta:-4,openingUnitCost:null};
  const envelope={actorId:actor,command};
  expect(decodeMobileStockRecovery(JSON.stringify(envelope),branch)).toEqual(envelope);
  expect(()=>decodeMobileStockRecovery(JSON.stringify(envelope),other)).toThrow();
  expect(()=>decodeMobileStockRecovery(JSON.stringify({...envelope,command:{...command,delta:0}}),branch)).toThrow();
  expect(()=>decodeMobileStockRecovery("not JSON",branch)).toThrow();
  expect(mobileStockRecoveryKey(tenant,branch)).not.toEqual(mobileStockRecoveryKey(tenant,other));
  const ui=source("components/pos-preview/rw-branch-stock-adjustment.tsx");
  expect(ui).toContain("recovered.actorId!==actorId");
  expect(ui).toContain("submit(pending.command)");
  expect(ui.indexOf("sessionStorage.setItem(recoveryKey")).toBeLessThan(ui.indexOf("await submit(payload,true)"));
  expect(ui).toContain("Scan next product");
  expect(ui).not.toContain("router.push(");
 });
});
