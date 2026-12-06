import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {describe,it,expect} from "vitest";
const read=(p:string)=>readFileSync(resolve(process.cwd(),p),"utf8");
describe("authoritative display identity routes",()=>{
 it("uses tenant id from authenticated session or pairing only",()=>{
  const p=read("src/app/api/pos/customer-display/v2/publish/route.ts");
  expect(p).toContain("loadDisplayTenantProfile(scope.session.tenant_id,true)");
  expect(p).toContain("...tenantDisplayIdentity(profile,branding)");
  expect(p).toContain('payload.phase!=="idle"&&!matchesDisplayTenantIdentity');
  const n=read("src/app/api/pos/customer-display/v2/native-state/route.ts");
  expect(n).toContain("loadDisplayTenantProfile(scope.session.tenant_id)");
  const l=read("src/app/api/pos/customer-display/route.ts");
  expect(l).toContain("loadDisplayTenantProfile(scope.tenantId)");
  expect(l).toContain('if(payload.version===2)return fail');
  expect(read("src/lib/server/customer-display-tenant-brand.ts")).toContain('.eq("id",tenantId)');
 });
});
