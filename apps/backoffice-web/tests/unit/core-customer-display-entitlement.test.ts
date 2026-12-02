import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {DEFAULT_PACKAGE_CATALOG} from "../../src/lib/subscription-catalog";
describe("core customer display package standard",()=>{
 it("includes the display in all three core plans without adding it to CUSTOM",()=>{
  for(const code of ["starter","growth","business"]){
   expect(DEFAULT_PACKAGE_CATALOG.find(p=>p.code===code)?.includedFeatureCodes).toContain("customer_facing_display");
  }
  expect(DEFAULT_PACKAGE_CATALOG.find(p=>p.code==="custom")?.includedFeatureCodes).not.toContain("customer_facing_display");
 });
 it("uses scoped data-only catalog grant and retains session, device and feature enforcement",()=>{
  const sql=readFileSync(resolve(process.cwd(),"../../scripts/sql/core-customer-display-entitlement.sql"),"utf8");
  expect(sql).toContain("p.code in ('starter','growth','business')");
  expect(sql).toContain("p.is_active=true and p.status='active'");
  expect(sql).toContain("on conflict (package_id,feature_code) do update set included=excluded.included");
  expect(sql).not.toMatch(/update\s+(public\.)?(tenant_subscription_contracts|tenant_feature_subscriptions|printer_profiles|subscription_packages)\b/i);
  for(const path of ["src/app/api/pos/customer-display/v2/publish/route.ts","src/app/api/pos/customer-display/v2/native-state/route.ts"]){
   const route=readFileSync(resolve(process.cwd(),path),"utf8");
   expect(route).toContain("requirePosSession()");
   expect(route).toContain('requirePermission(scope, "sale:create")');
   expect(route).toContain('"customer_facing_display"');
   expect(route).toContain("scope.session.device_id");
  }
 });
});
