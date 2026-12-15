import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
const sales=readFileSync("src/app/api/pos/sales/route.ts","utf8");
const mvp=readFileSync("src/lib/services/pos-sales-mvp-service.ts","utf8");
it("keeps all paged sales reads tenant and branch scoped",()=>{
 const section=sales.slice(sales.indexOf("export async function GET"),sales.indexOf("const normalizedProducts"));
 const product=section.slice(section.indexOf("const queryProducts"),section.indexOf("const selectCandidates"));
 for(const token of ['.eq("tenant_id", auth.tenantId!)','.eq("branch_id", auth.branchId!)','.is("deleted_at",null)','.eq("is_active", true)','.gt("id",after)','.limit(size)'])expect(product).toContain(token);
 for(const table of ["recipes","product_channel_prices"]){
  const matches=section.split('supabase.from("'+table+'")').slice(1);
  expect(matches.length).toBe(table==="recipes"?2:1);
  for(const match of matches){const block=match.slice(0,match.indexOf("}),"));for(const token of ['.eq("tenant_id",auth.tenantId!)','.eq("branch_id",auth.branchId!)','.gt("id",after)','.limit(size)'])expect(block).toContain(token);}
 }
 expect(mvp).toContain('.is("deleted_at",null)');
});
it("keeps stale edit recovery explicit and scoped",()=>{
 const api=readFileSync("src/app/api/backoffice/rw-catalog/route.ts","utf8");
 const popup=readFileSync("src/components/pos-preview/rw-product-popup.tsx","utf8");
 expect(api).toContain('if(code==="RW_CATALOG_CONFLICT"&&c.productId)');
 expect(api).toContain('.eq("tenant_id",a.tenantId).eq("branch_id",a.branchId).eq("id",c.productId).eq("is_active",true).is("deleted_at",null)');
 expect(popup).toContain("item.id===product.id");
 expect(popup).toContain("Reload latest saved values (discard unsaved changes)");
});
