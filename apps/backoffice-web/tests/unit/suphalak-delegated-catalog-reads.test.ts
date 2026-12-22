import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";

describe("delegated catalog read boundary",()=>{
 const page=readFileSync("src/app/preview/pos/stock/page.tsx","utf8");
 const loader=page.slice(page.indexOf("async function loadDelegatedCatalog("),page.indexOf("export default async function PosStockPage("));
 it("checks target catalog release before any delegated catalog or category read",()=>{
  const featureGate=page.indexOf("const delegatedCatalogFeatureAllowed=");
  const release=page.indexOf('const release=await supabase.from("rw_live_branch_release")');
  expect(featureGate).toBeGreaterThan(0);
  expect(featureGate).toBeLessThan(release);
  expect(page.slice(featureGate,release)).toContain("await delegatedCatalogTargetFeatureEnabled(auth,selectedBranchId)");
  expect(page.slice(featureGate,release)).toContain("catalogTargetAuthorized && delegatedCatalogFeatureAllowed &&");
  const denied=page.indexOf("if(!delegatedCatalogFeatureAllowed||(delegatedCatalogAccess&&!rwCatalogEnabled))");
  expect(denied).toBeGreaterThan(0);
  expect(denied).toBeLessThan(page.indexOf("if (rwCatalogEnabled && process.env.RW_PRODUCT_UNITS_ENABLED"));
  expect(denied).toBeLessThan(page.indexOf("if(bulkView)"));
  expect(denied).toBeLessThan(page.indexOf("await loadDelegatedCatalog(supabase"));
  expect(page.slice(denied,page.indexOf("if (rwCatalogEnabled && process.env.RW_PRODUCT_UNITS_ENABLED"))).toContain("return <section");
 });
 it("never uses ordinary ingredient, delivery or settings queries on delegated path",()=>{
  expect(page).toContain("if(delegatedCatalogAccess){");
  expect(page).toContain("}else{\n    const queryActiveProducts");
  for(const table of ["product_channel_prices","delivery_channel_configs","branch_inventory_settings"])expect(loader).not.toContain(table);
  expect(loader).not.toContain("ingredients(");
  expect(loader).toContain('.eq("base_unit","piece").like("name","STOCK:%")');
  expect(loader).toContain("if(stockEnabled&&rows.length)");
  expect(loader).toContain("usage.get(c.ingredientId)!==1");
  expect(loader).toContain("group.length===1");
  expect(loader).toContain('.eq("tenant_id",tenantId).eq("branch_id",branchId)');
 });
 it("serializes allowlisted product fields, not raw metadata or ordinary ingredient settings",()=>{
  const dto=loader.slice(loader.indexOf("const result: ProductRow[]="),loader.indexOf("return {products:result"));
  expect(dto).toContain("id:p.id,sku:p.sku,name:p.name");
  expect(dto).toContain("rw_reference_cost:explicitRetailPrice(p.reference_raw)");
  expect(dto).not.toContain("...p");
  for(const field of ["metadata:","ingredient_id","allow_negative_stock","delivery_price_preview"])expect(dto).not.toContain(field);
  expect(page).toContain('!mobileCount&&initialParams.view!=="phone-stock"');
 });
});
