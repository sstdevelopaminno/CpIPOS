import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {describe,it,expect} from "vitest";
describe("RW legacy direct payment fence source contract",()=>{
 for(const path of ["orders/[orderId]/pay/route.ts","payments/route.ts","sales/route.ts"]){
  it("guards POST before any payment request parsing: "+path,()=>{
   const source=readFileSync(fileURLToPath(new URL("../../src/app/api/pos/"+path,import.meta.url)),"utf8");
   const post=source.slice(source.indexOf("export async function POST"));
   const guard=post.indexOf("await checkRwLegacyWriteFence(scope.session.tenant_id,scope.session.branch_id)");
   const denied=post.indexOf("if(rwFence)");
   expect(guard).toBeGreaterThan(path==="sales/route.ts"?post.indexOf("await requireSalesSessionContext("):post.indexOf("requirePermission(scope,"));
   expect(denied).toBeGreaterThan(guard);
   expect(denied).toBeLessThan(post.indexOf(".json()"));
  });
 }
});
