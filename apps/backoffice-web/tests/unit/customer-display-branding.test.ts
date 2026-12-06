import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {customerDisplayBrandingCookie,customerDisplayBrandingCookieValue,readCustomerDisplayBranding,resolveCustomerDisplayLogo} from "@/lib/customer-display-branding";
const scope={tenantId:"t1",branchId:"b1",id:"d1"};
describe("customer display idle logo preference",()=>{
 it("preserves existing store branding by default and falls back when no logo is configured",()=>{
  expect(readCustomerDisplayBranding("",customerDisplayBrandingCookie(scope))).toBe("store");
  expect(resolveCustomerDisplayLogo("store"," https://example.com/logo.png ")).toBe("https://example.com/logo.png");
  for(const value of [null,undefined,"","  ",42])expect(resolveCustomerDisplayLogo("store",value)).toBeNull();
  expect(resolveCustomerDisplayLogo("system","https://example.com/logo.png")).toBeNull();
 });
 it("isolates settings by tenant branch and terminal and rejects invalid values",()=>{
  const key=customerDisplayBrandingCookie(scope)!;
  const cookie=customerDisplayBrandingCookieValue(key,"system",true);
  expect(cookie).toContain("SameSite=Lax; Secure");
  expect(readCustomerDisplayBranding(cookie,key)).toBe("system");
  for(const changed of [{tenantId:"t2"},{branchId:"b2"},{id:"d2"}])expect(readCustomerDisplayBranding(cookie,customerDisplayBrandingCookie({...scope,...changed}))).toBe("store");
  expect(customerDisplayBrandingCookie({...scope,id:null})).toBeNull();
  expect(readCustomerDisplayBranding(key+"=invalid",key)).toBe("store");
 });
 it("connects the settings and existing publisher to the same preference without touching sale amounts",()=>{
  const read=(name:string)=>readFileSync(new URL("../../src/components/pos/"+name,import.meta.url),"utf8");
  expect(read("pos-customer-display-v2-setup.tsx")).toContain("customerDisplayBrandingCookie(terminal)");
  const publisher=read("pos-customer-display-v2-publisher.tsx");
  expect(publisher).toContain("tenantId:String(snapshot?.tenant_id");
  expect(publisher).toContain("store_logo_url: resolveCustomerDisplayLogo(branding,snapshot?.store_profile?.logo_url)");
  expect(publisher).toContain("store_logo: imageFingerprint(payload.store_logo_url)");
  expect(read("pos-customer-display-v2-screen.tsx")).toContain("failedSource===source) return <SystemBrand />");
 });
});
