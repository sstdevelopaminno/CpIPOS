import {describe,it,expect} from "vitest";
import {tenantDisplayIdentity,matchesDisplayTenantIdentity,verifiedDisplayPayload} from "@/lib/customer-display-tenant-brand";
const shop={id:"tenant-a",name:"Shop A legal",display_name:"Shop A",logo_url:"https://example.com/a.png"};
const foreign={store_name:"Shop B",store_logo_url:"https://example.com/b.png",version:2,phase:"cart",order_no:"B-1",items:[{name:"foreign item"}],total_amount:99,payment_qr_url:"https://example.com/qr.png"};
describe("customer display tenant branding boundary",()=>{
 it("always uses the authenticated shop's logo and name, never the client's cached brand",()=>{
  expect(tenantDisplayIdentity(shop,"store")).toEqual({store_name:"Shop A",store_logo_url:shop.logo_url});
  expect(tenantDisplayIdentity(shop,"system").store_logo_url).toBeNull();
  expect(tenantDisplayIdentity({...shop,logo_url:null},"store").store_logo_url).toBeNull();
  expect(tenantDisplayIdentity({...shop,logo_url:"javascript:bad"},"store").store_logo_url).toBeNull();
  expect(matchesDisplayTenantIdentity(foreign,shop)).toBe(false);
  expect(matchesDisplayTenantIdentity({...foreign,store_name:shop.name,store_logo_url:shop.logo_url},shop)).toBe(true);
 });
 it("repairs foreign idle branding and clears potentially foreign active bills",()=>{
  expect(verifiedDisplayPayload({...foreign,phase:"idle",items:[],total_amount:0,order_no:null,payment_qr_url:null},shop,"store")).toMatchObject({store_name:"Shop A",store_logo_url:shop.logo_url,phase:"idle"});
  for(const phase of ["cart","cash","qr","paid"])expect(verifiedDisplayPayload({...foreign,phase},shop,"store")).toMatchObject({phase:"idle",store_name:"Shop A",store_logo_url:shop.logo_url,items:[],total_amount:0,order_no:null,payment_qr_url:null});
 });
 it("preserves verified active bill and respects system mode",()=>{
  const own={...foreign,store_name:"Shop A",store_logo_url:shop.logo_url};
  expect(verifiedDisplayPayload(own,shop,"system")).toMatchObject({phase:"cart",items:own.items,total_amount:99,store_logo_url:null});
 });
});
