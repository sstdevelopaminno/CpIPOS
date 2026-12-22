import {expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {parseRwCatalogCommand} from "@/lib/retail-wholesale/catalog-command";
const read=(path:string)=>readFileSync(new URL("../../src/"+path,import.meta.url),"utf8");
it("opens verified existing SKU for explicit edit without creating duplicates",()=>{
 const api=read("app/api/backoffice/rw-catalog/route.ts");
 expect(api).toContain("!await catalogTargetAllowed(a,c.branchId)");
 expect(api.indexOf("!await catalogTargetAllowed(a,c.branchId)")).toBeLessThan(api.indexOf(".rpc("));
 expect(api).toContain('.eq("tenant_id",a.tenantId).eq("branch_id",c.branchId)');
 expect(api).toContain("conflict.existingProduct?.active?");
 expect(api).toContain("row.is_active&&!row.deleted_at");
 expect(api).toContain("updated_at:matched.updated_at");
 const popup=read("components/pos-preview/rw-product-popup.tsx");
 expect(popup).toContain("setRecoveredProduct(item);loadFields(item)");
 expect(popup).toContain('action:product?"edit":"create"');
 expect(popup).toContain("expectedUpdatedAt:product?.updated_at??null");
 expect(popup).toContain("onClick={openExistingEditor}");
 expect(read("components/pos-preview/mobile-stock.tsx")).toContain("product={selected}");
 expect(read("app/preview/pos/stock/page.tsx")).toContain("category,price,updated_at,special_price");
});
it("permits editing existing zero-priced catalog records without stock writes",()=>{
 for(const sku of ["8851301406143","8851301708162"]){
  const c=parseRwCatalogCommand({action:"edit",branchId:"00000000-0000-0000-0000-000000000011",productId:"00000000-0000-0000-0000-000000000041",expectedUpdatedAt:"2026-12-14T11:49:00Z",skuMode:"manual",sku,name:"Bag",category:"Plastic",storePrice:"0",onlinePrice:"",specialPrice:"",wholesalePrice:"",recommended:false},()=>"UNUSED");
  expect(c).toMatchObject({action:"edit",sku,storePrice:0});
  expect(c).not.toHaveProperty("skuEdit");
  expect(c).not.toHaveProperty("stockQuantity");
 }
});
