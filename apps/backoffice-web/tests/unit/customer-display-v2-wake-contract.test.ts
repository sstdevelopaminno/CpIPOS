import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {describe,it,expect} from "vitest";
const read=(p:string)=>readFileSync(resolve(process.cwd(),p),"utf8");
describe("Customer Display V2 wake and recovery contract",()=>{
 it("uses acknowledged wake hints without publishing sale data to local event channels",()=>{
  const lib=read("src/lib/customer-display-v2.ts");
  expect(lib).toContain("JSON.stringify({ channel, nonce: Math.random(), at: Date.now() })");
  expect(lib).toContain("bus.postMessage(message)");
  expect(lib).toContain("if (typeof raw !==");
  for(const name of ["pos-customer-display-v2-publisher","recycling-customer-display-publisher"]){
   const source=read("src/components/pos/"+name+".tsx");
   expect(source).toContain("signalCustomerDisplayUpdate(result.data?.channel)");
   expect(source).not.toContain("keepalive: true");
  }
 });
 it("keeps authenticated reads, channel filtering, cancellation and payment fail-closed behavior",()=>{
  for(const name of ["native","live"]){
   const source=read("src/components/pos/pos-customer-display-v2-"+name+".tsx");
   expect(source).toContain("subscribeCustomerDisplayUpdates(updatedChannel");
   expect(source).toContain("updatedChannel === channel");
   expect(source).toContain("activeController?.abort()");
   expect(source).toContain("previous?.phase === 'cart' && remaining > 0");
   expect(source).toContain("x-pos-customer-display-cache");
   expect(source).toContain("RECYCLING_DISPLAY_LEASE_MS");
   expect(source).not.toContain("setClock(Date.now())");
  }
 });
});
