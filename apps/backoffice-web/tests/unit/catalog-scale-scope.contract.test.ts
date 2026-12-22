import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
it("keeps stale edit recovery explicit and scoped",()=>{
 const api=readFileSync("src/app/api/backoffice/rw-catalog/route.ts","utf8");
 const popup=readFileSync("src/components/pos-preview/rw-product-popup.tsx","utf8");
 expect(api).toContain('if(code==="RW_CATALOG_CONFLICT"&&c.productId)');
 expect(api).toContain("!await catalogTargetAllowed(a,c.branchId)");
 expect(api.indexOf("!await catalogTargetAllowed(a,c.branchId)")).toBeLessThan(api.indexOf(".rpc("));
 expect(api).toContain('.eq("tenant_id",a.tenantId).eq("branch_id",c.branchId).eq("id",c.productId).eq("is_active",true).is("deleted_at",null)');
 expect(popup).toContain("item.id===product.id");
 expect(popup).toContain("Reload latest saved values (discard unsaved changes)");
});
