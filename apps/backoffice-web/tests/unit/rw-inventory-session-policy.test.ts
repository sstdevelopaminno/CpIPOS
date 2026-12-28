import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {parseInventoryPieceCount,validInventoryMovement} from "@/lib/retail-wholesale/inventory-count-safety";
import {inventorySessionEnabled,parseInventoryLogin,parseInventoryScope,RW_INVENTORY_COOKIE} from "@/lib/retail-wholesale/inventory-session-policy";
const branch="00000000-0000-4000-8000-000000000011",other="00000000-0000-4000-8000-000000000012",tenant="00000000-0000-4000-8000-000000000001",user="00000000-0000-4000-8000-000000000031";
const env={VERCEL_ENV:"production",NEXT_PUBLIC_SUPABASE_URL:"https://deejlitaivfnsbwqdugy.supabase.co",RW_LIVE_READINESS_ENABLED:"true",RW_INVENTORY_SESSION_ENABLED:"true",RW_CATALOG_ENABLED:"true",RW_LIVE_BRANCH_STOCK_ENABLED:"true"};
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("RW dedicated inventory role and login",()=>{
 it("requires all explicit Primary production gates",()=>{
  expect(inventorySessionEnabled(env)).toBe(true);
  for(const key of ["RW_LIVE_READINESS_ENABLED","RW_INVENTORY_SESSION_ENABLED","RW_CATALOG_ENABLED","RW_LIVE_BRANCH_STOCK_ENABLED"])expect(inventorySessionEnabled({...env,[key]:"false"})).toBe(false);
  expect(inventorySessionEnabled({...env,VERCEL_ENV:"preview"})).toBe(false);
 });
 it("preserves employee code zeros and rejects caller-supplied authority",()=>{
  const input={branchId:branch,employeeCode:"00042",pin:"123456"};
  expect(parseInventoryLogin(input)).toEqual(input);
  for(const patch of [{role:"owner"},{tenantId:tenant},{employeeCode:"EMP-42"},{pin:"123"},{branchId:[branch,other]}])expect(()=>parseInventoryLogin({...input,...patch})).toThrow("RW_INVENTORY_INVALID");
 });
 it("accepts only inventory roles and exact live branch, not expired sessions",()=>{
  const now=Date.parse("2026-12-06T00:00:00Z"),expiresAt=new Date(now+60000).toISOString();
  const scope={tenantId:tenant,branchId:branch,userId:user,role:"warehouse_staff",expiresAt};
  for(const role of ["owner","manager","warehouse_staff"])expect(parseInventoryScope({...scope,role},branch,now)?.role).toBe(role);
  for(const role of ["staff","accountant","kitchen","it_admin"])expect(parseInventoryScope({...scope,role},branch,now)).toBeNull();
  expect(parseInventoryScope(scope,other,now)).toBeNull();
  expect(parseInventoryScope(scope,branch,now+60000)).toBeNull();
  expect(parseInventoryScope({...scope,expiresAt:new Date(now+86400000).toISOString()},branch,now)).toBeNull();
  expect(RW_INVENTORY_COOKIE).toBe("__Host-rw_inventory_v1");
 });
 it("uses a separate cookie and exact request replay rather than a POS session",()=>{
  const login=read("app/api/backoffice/rw-inventory/login/route.ts"),api=read("app/api/backoffice/rw-inventory/count/route.ts"),ui=read("components/pos-preview/rw-inventory-mobile-count.tsx");
  expect(login).toContain("rw_inventory_login_admit_v1");expect(login).toContain("Secure; HttpOnly; SameSite=Strict");expect(login).not.toContain("createPosSession(");
  expect(api).toContain("rw_inventory_count_adjust_v1");expect(api).not.toContain("getPosApiAuthContext");
  expect(ui).toContain("sessionStorage.setItem(storageKey,JSON.stringify(command))");expect(ui).toContain("JSON.stringify(command)");
 });
 it("releases only a ledger-proven stale catalogue edit after uncertain retry",()=>{
  const ui=read("components/pos-preview/rw-inventory-mobile-count.tsx");
  expect(ui).toContain('const staleEdit=!("delta" in command)&&res.status===409&&body?.error?.code==="RW_CATALOG_CONFLICT"');
  expect(ui).toContain('if(staleEdit||(!pending&&res.status===409&&body?.error?.code!=="RW_STOCK_REQUEST_CONFLICT"))');
  expect(ui).toContain('if(staleEdit){setProduct(null);setSku("");setQty("");setEditName("");setEditCategory("");}');
 });
 it("rejects ambiguous quantity input and checks the exact movement arithmetic",()=>{
  for(const x of ["1.5","-2","1e3","1,000","2kg","0","","1000000000"," 2"])expect(parseInventoryPieceCount(x)).toBeNull();
  expect(parseInventoryPieceCount("0012")).toBe(12);
  const command={productId:branch,delta:3},movement={productId:branch,movementId:user,quantityBefore:10,quantityAfter:13,duplicateRequest:false};
  expect(validInventoryMovement(movement,command)).toBe(true);
  for(const patch of [{productId:other},{quantityAfter:12},{quantityBefore:-1},{quantityAfter:13.5},{duplicateRequest:undefined}])expect(validInventoryMovement({...movement,...patch},command)).toBe(false);
 });
 it("keeps portrait count isolated and explicitly selects direction for every SKU",()=>{
  const ui=read("components/pos-preview/rw-inventory-mobile-count.tsx");
  const page=read("app/rw-inventory/count/page.tsx");
  expect(page).toContain('viewportFit:"cover"');
  expect(page).not.toContain("PosViewportGuard");
  expect(ui).toContain("h-[100dvh]");
  expect(ui).toContain("setQty(\"\");setDirection(null)");
  expect(ui).toContain("product.sku!==sku.trim()");
  expect(ui).not.toContain("<details");
  expect(ui).toContain("validInventoryMovement(data,command)");
 });
 it("gates warehouse role provisioning and disallows account conversion",()=>{
  const api=read("app/api/pos/users/route.ts"),ui=read("components/pos/pos-users-module.tsx");
  expect(api).toContain("rw_warehouse_staff_provision_ready_v1");
  expect(api).toContain("if(warehouse&&existingProfile?.id)");
  expect(api).toContain('if((targetRole==="warehouse_staff")!==(requestedRole==="warehouse_staff"))');
  expect(ui).toContain('warehouse_staff: "พนักงานคลังสินค้า"');
  expect(ui).toContain("canManageWarehouseStaff");
 });
});
