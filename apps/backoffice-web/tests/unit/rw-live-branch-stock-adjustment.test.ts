import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {parseRwBranchStockAdjustment,rwBranchStockEnvironmentAllowed,rwBranchStockReleaseAllowed} from "@/lib/retail-wholesale/branch-stock-adjustment";
const branchId="00000000-0000-4000-8000-000000000011";
const productId="00000000-0000-4000-8000-000000000041";
const requestId="00000000-0000-4000-8000-000000000099";
const command={branchId,productId,requestId,kind:"count_adjustment",delta:-3,openingUnitCost:null,reason:"verified count",evidence:"COUNT-01",pin:"synthetic-pin"};
const env={VERCEL_ENV:"production",NEXT_PUBLIC_SUPABASE_URL:"https://deejlitaivfnsbwqdugy.supabase.co",RW_LIVE_READINESS_ENABLED:"true",RW_CATALOG_ENABLED:"true",RW_LIVE_BRANCH_STOCK_ENABLED:"true",RATE_LIMIT_BACKEND:"upstash",rateLimitConfigured:true};
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("RW staged branch stock policy",()=>{
 it("requires explicit production release, correct data plane and distributed rate limiting",()=>{
  expect(rwBranchStockEnvironmentAllowed(env)).toBe(true);
  expect(rwBranchStockEnvironmentAllowed({...env,RATE_LIMIT_BACKEND:"memory",rateLimitConfigured:false,RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED:"true"})).toBe(true);
  expect(rwBranchStockEnvironmentAllowed({...env,VERCEL_ENV:"preview",RATE_LIMIT_BACKEND:"memory",rateLimitConfigured:false,RW_BRANCH_STOCK_DB_RATE_LIMIT_ENABLED:"true"})).toBe(false);
  for(const patch of [{VERCEL_ENV:"preview"},{NEXT_PUBLIC_SUPABASE_URL:"https://example.invalid"},{RW_LIVE_READINESS_ENABLED:undefined},{RW_CATALOG_ENABLED:"false"},{RW_LIVE_BRANCH_STOCK_ENABLED:undefined},{RATE_LIMIT_BACKEND:"memory"},{rateLimitConfigured:false}])expect(rwBranchStockEnvironmentAllowed({...env,...patch})).toBe(false);
  expect(rwBranchStockReleaseAllowed({stage:"readiness",catalog_enabled:true,branch_stock_adjustment_enabled:true})).toBe(true);
  for(const row of [null,undefined,{stage:"readiness",catalog_enabled:true},{stage:"readiness",catalog_enabled:true,branch_stock_adjustment_enabled:false},{stage:"disabled",catalog_enabled:true,branch_stock_adjustment_enabled:true}])expect(rwBranchStockReleaseAllowed(row)).toBe(false);
 });
 it("parses signed whole-piece corrections and opening balance costs",()=>{
  expect(parseRwBranchStockAdjustment(command)).toMatchObject({delta:-3,openingUnitCost:null});
  expect(parseRwBranchStockAdjustment({...command,kind:"opening_balance",delta:5,openingUnitCost:"12.50"})).toMatchObject({delta:5,openingUnitCost:12.5});
 });
 it("rejects invalid quantity, missing evidence, cost manipulation, and scope injection",()=>{
  for(const patch of [{delta:0},{delta:1.5},{delta:1000000000},{delta:"3"},{evidence:""},{pin:""},{kind:"purchase"},{openingUnitCost:"4.50"},{kind:"opening_balance",delta:-2,openingUnitCost:"12.50"},{kind:"opening_balance",delta:2,openingUnitCost:"0"},{kind:"opening_balance",delta:2,openingUnitCost:"12.345"},{tenantId:"foreign"},{actorId:"foreign"},{approverId:"foreign"}])expect(()=>parseRwBranchStockAdjustment({...command,...patch})).toThrow();
 });
 it("keeps staged stock controls out of every non-RW mode and preserves legacy UAT routing",()=>{
  const table=read("components/pos-preview/stock-products-table.tsx");
  const page=read("app/preview/pos/stock/page.tsx");
  expect(table).toContain("retailWholesale&&!rwAtomicUat&&canManageCatalog&&<>");
  expect(table).toContain("<RwBranchStockAdjustment key={branchId}");
  expect(table).not.toContain("<RwBranchStockAdjustment th={th} branchId={branchId} productId={item.id}");
  expect(table).toContain("!retailWholesale||rwAtomicUat?<StockRowActionIcons");
  expect(page).toContain("rwBranchStockEnabled=false");
  expect(page).toContain("rwBranchStockEnabled={rwBranchStockEnabled&&!rwDataWarning}");
  expect(page).toContain("branch_stock_adjustment_enabled");
 });
 it("keeps write fences while removing persistent rollout warnings from customer UI",()=>{
  const bulk=read("components/pos-preview/rw-bulk-catalog-entry.tsx");
  const page=read("app/preview/pos/stock/page.tsx");
  expect(bulk).toContain("||!canManage||!enabled||(branchId!==sessionBranchId&&!delegatedCatalogAccess)");
  expect(bulk).not.toContain('id="rw-bulk-save-blocked"');
  expect(bulk).not.toContain("โดยไม่ข้ามสิทธิ์ของสาขา");
  expect(bulk).toContain('title={blockedReason||undefined}');
  const table=read("components/pos-preview/stock-products-table.tsx");
  expect(table).not.toContain("ระบบยอดยกมาและปรับเพิ่ม/ตัดสต๊อกของสาขานี้ยังไม่ได้รับอนุมัติ");
  expect(bulk).toContain('const saveLocked=!recoveryReady||busy||branchPending||!!saved||uncertain||!canManage||!enabled||(branchId!==sessionBranchId&&!delegatedCatalogAccess)||!!recoveryBatch&&!batchEnabled;');
  expect(bulk).toContain('const locked=saveLocked||!!recoveryBatch;');
  expect(bulk).toContain('if(running.current||saveLocked||!enabled||(branchId!==sessionBranchId&&!delegatedCatalogAccess)||nextBranchId!==branchId)return;');
  expect(bulk).toContain('const n=recoveryBatch??await ensureBatch();issuedBatch=n;');
  expect(bulk).toContain('if((recoveryBatch&&!definitive)||!body?.error?.code||res.status>=500){unconfirmed();return;}');
  expect(bulk).toContain('const definitive=append&&isDefinitiveMasterAppendRejection(res.status,body?.error?.code);');
  expect(bulk).toContain('localStorage.removeItem(recoveryPrefix+appendRequest.current);appendRequest.current=null;setRecoveryBatch(null);');
  expect(page).not.toContain("bulkDisabledReason");
  expect(page).toContain("const catalogTargetAuthorized=selectedBranchId===auth.branchId||delegatedCatalogAccess;");
  expect(page).toContain("const manage=canManageCatalog&&catalogTargetAuthorized");
  expect(page).toContain('enabled={manage&&rwCatalogEnabled&&process.env.RW_BULK_CATALOG_ENABLED==="true"}');
 });
 it("preserves exact retry command, blocks repeated submissions without client PIN",()=>{
  const s=read("components/pos-preview/rw-branch-stock-adjustment.tsx");
  expect(s).toContain("uncertain&&request.current?.fingerprint!==fingerprint");
  expect(s).toContain("request.current={id:crypto.randomUUID(),fingerprint}");
  expect(s).toContain("requestId:pending.id");
  expect(s).toContain("finally{running.current=false;setBusy(false);}");
  expect(s).not.toContain("Owner/manager PIN");
 });
});
