import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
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
