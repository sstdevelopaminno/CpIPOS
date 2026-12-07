import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {rwCatalogScopeAllowed,rwCatalogReleaseAllowed,rwCatalogProductMatches} from "@/lib/retail-wholesale/catalog-access";
const read=(p:string)=>readFileSync(new URL("../../src/"+p,import.meta.url),"utf8");
describe("RW catalogue usability boundaries",()=>{
 it("renders a body portal with a scrollable form and persistent controls",()=>{
 const s=read("components/pos-preview/rw-product-popup.tsx");
 expect(s).toContain("createPortal(");
 expect(s).toContain("document.body)");
 expect(s).toContain("min-h-0 flex-1 overflow-y-auto");
 expect(s).toContain("aria-labelledby={dialogId}");
 expect(s).toContain('event.key==="Escape"');
 expect(s).toContain("trigger?.focus()");
 expect(s).not.toContain("pendingRef");
 expect(s).toContain("if(!running.current&&!categoryRunning.current&&!imageRunning.current)");
 expect(s).toContain("function close(){if(running.current||categoryRunning.current||imageRunning.current||busy||categoryBusy||imageBusy)return;");
 expect(s).toContain("!enabled||disabled");
 });
 it("uses verified category selection and preserves existing save and upload flow",()=>{
 const s=read("components/pos-preview/rw-product-popup.tsx");
 expect(s).toContain("category:selectedCategory");
 expect(s).toContain("normalizeCategoryKey(n)===normalizeCategoryKey(category)");
 expect(s).toContain("setSavedId(id)");
 expect(s).toContain("if(image)await uploadImage(id,image)");
 });
 it("limits inline search and new status to RW while retaining shared filter and legacy controls",()=>{
 const s=read("components/pos-preview/stock-products-table.tsx");
 expect(s).toContain('{retailWholesale&&<section aria-label={th?"ค้นหาสินค้าในสาขา"');
 expect(s).toContain('value={productSearchText}');
 expect(s).toContain('value={productCategoryFilter}');
 expect(s).toContain('retailWholesale&&item.stock_on_hand_units==null&&item.is_active');
 expect(s).toContain("EditProductPopupButton");
 expect(s).toContain("StockRowActionIcons");
 expect(s).toContain("canManageCatalog&&rwCatalogEnabled?<span>");
 expect(s).toContain("loaded products");
 });
});

describe("WP-01.1 RW catalogue authorization and search",()=>{
 const scope={enabled:"true",role:"owner",sessionBranchId:"branch-a",requestedBranchId:"branch-a"};
 it("allows only enabled owner/manager writes in the current session branch",()=>{
  expect(rwCatalogScopeAllowed(scope)).toBe(true);
  expect(rwCatalogScopeAllowed({...scope,role:"manager"})).toBe(true);
  for(const role of ["staff","cashier","admin",null]) expect(rwCatalogScopeAllowed({...scope,role})).toBe(false);
  for(const enabled of ["false","TRUE",undefined]) expect(rwCatalogScopeAllowed({...scope,enabled})).toBe(false);
  expect(rwCatalogScopeAllowed({...scope,sessionBranchId:null})).toBe(false);
  expect(rwCatalogScopeAllowed({...scope,requestedBranchId:"branch-b"})).toBe(false);
 });
 it("denies absent, dormant and non-boolean branch release records",()=>{
  expect(rwCatalogReleaseAllowed({stage:"readiness",catalog_enabled:true})).toBe(true);
  for(const release of [null,undefined,{stage:"draft",catalog_enabled:true},{stage:"readiness",catalog_enabled:false},{stage:"readiness",catalog_enabled:"true"}]) expect(rwCatalogReleaseAllowed(release)).toBe(false);
 });
 it("normalizes search and category selection while retaining leading SKU zeros",()=>{
  const item={name:"สินค้า   ทดสอบ",sku:"000123",category:"  Retail   Goods "};
  expect(rwCatalogProductMatches(item,"สินค้า ทดสอบ","retail goods")).toBe(true);
  expect(rwCatalogProductMatches(item,"０００１２３","all")).toBe(true);
  expect(rwCatalogProductMatches(item,"000124","all")).toBe(false);
  expect(rwCatalogProductMatches(item,"","other")).toBe(false);
  expect(rwCatalogProductMatches({...item,category:null},"000123","all")).toBe(true);
 });
 it("checks authorization before shared category mutations and preserves the RW-only boundary",()=>{
  const s=read("app/api/backoffice/catalog/route.ts");
  const start=s.indexOf("// RW category writes");
  const end=s.indexOf("// The RW atomic catalog",start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const guard=s.slice(start,end);
  for(const text of ['body.action === "create_category"','body.action === "rename_category"','body.action === "delete_category"','strictWrite: true','=== "retail_wholesale"','getPosApiAuthContext','session.tenantId !== auth.tenantId','session.userId !== auth.userId','rwCatalogScopeAllowed','rw_require_live_actor_v1','rw_live_branch_release','rwCatalogReleaseAllowed','RW_ORIGIN_FORBIDDEN']) expect(guard).toContain(text);
  expect(s).toContain('message === "RW_CATALOG_MODE_UNAVAILABLE"');
 });
 it("gates category controls and search changes without changing legacy filtering",()=>{
  const table=read("components/pos-preview/stock-products-table.tsx");
  const popup=read("components/pos-preview/rw-product-popup.tsx");
  const page=read("app/preview/pos/stock/page.tsx");
  expect(table).toContain("if (retailWholesale) {");
  expect(table).toContain("if(activeBatch&&batchResult?.data)return batchResult.data.productIds.includes(item.id);");
  expect(table).toContain('if(activeBatch&&batchResult?.error!=="RW_BATCH_NOT_FOUND")return false;');
  expect(table).toContain("return rwCatalogProductMatches(item, productSearchText, productCategoryFilter);");
  expect(table).toContain('(!retailWholesale || (canManageCatalog && rwCatalogEnabled))');
  expect(table).toContain("retailWholesale&&rwDataIncomplete");
  expect(page).toContain("rwDataIncomplete={!!rwDataWarning}");
  expect(popup).toContain("disabled={disabled||!enabled} onClick={reset}");
  expect(popup).toContain("categoryRunning.current||running.current||imageRunning.current||busy||!enabled||disabled||savedId");
  expect(popup).toContain("Object.hasOwn(messages,raw)");
  expect(popup).toContain('el.matches(":disabled")');
 });
 it("keeps ordinary UI mode fallback and makes only strict writes fail closed",()=>{
  const s=read("lib/server/custom-stock-ui-policy.ts");
  expect(s).toContain("options: { strictWrite?: boolean } = {}");
  expect(s).toContain('if (options.strictWrite) throw new Error("RW_CATALOG_MODE_UNAVAILABLE")');
  expect(s).toContain('if(error)return unavailable()');
  expect(s).toContain("if(packageError||!plan)return unavailable()");
  expect(s).toContain("if(options.strictWrite && modes.retail_wholesale===true)return unavailable()");
 });
});
