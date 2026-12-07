import {describe,it,expect} from "vitest";
import {customerDisplaySourceMatches,acceptCustomerDisplaySnapshot} from "@/lib/customer-display-sync";
import type {CustomerDisplayV2Payload} from "@/lib/customer-display-v2";
const scope={tenantId:"t",branchId:"b",id:"d",code:"POS01"};
const identity={tenant_id:"t",branch_id:"b",device_id:"d",device_code:"POS01"};
const base={device_id:"d",device_code:"POS01",updated_at:"2026-12-06T12:00:00Z",phase:"cart",store_logo_url:"https://example.com/store.png",store_name:"Shop"} as CustomerDisplayV2Payload;
describe("customer display scope and ordering",()=>{
 it("rejects stale or different shop, branch and terminal snapshots",()=>{
  expect(customerDisplaySourceMatches(identity,scope)).toBe(true);
  for(const patch of [{tenant_id:"other"},{branch_id:"other"},{device_id:"other"},{device_code:"other"}])expect(customerDisplaySourceMatches({...identity,...patch},scope)).toBe(false);
  expect(customerDisplaySourceMatches(null,scope)).toBe(false);
  expect(customerDisplaySourceMatches({...identity,device_id:null},scope)).toBe(true);
 });
 it("does not resurrect a cleared bill from an earlier cache response",()=>{
  const idle={...base,phase:"idle",updated_at:"2026-12-06T12:00:01Z"} as CustomerDisplayV2Payload;
  expect(acceptCustomerDisplaySnapshot(idle,base)).toBe(idle);
  expect(acceptCustomerDisplaySnapshot(base,idle)).toBe(idle);
  expect(acceptCustomerDisplaySnapshot(idle,{...idle,phase:"paid"})).toBe(idle);
  const system={...idle,store_logo_url:null};
  expect(acceptCustomerDisplaySnapshot(idle,system)).toBe(system);
 });
});
