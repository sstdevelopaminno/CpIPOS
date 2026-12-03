import {afterEach,describe,expect,it,vi} from "vitest";
import {webcrypto} from "node:crypto";
import {readPickupAttempt,reservePickupAttempt,releaseRejectedPickupAttempt} from "../../src/lib/optical-pickup-attempt";
const order="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002";
const rejection={ok:false,headers:new Headers({"X-Optical-Transaction-State":"not-started"})};
const unknown={ok:false,headers:new Headers()};
function setup(){
 const values=new Map<string,string>();
 vi.stubGlobal("crypto",webcrypto);
 vi.stubGlobal("sessionStorage",{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)});
 return values;
}
afterEach(()=>vi.unstubAllGlobals());
describe("Optical pickup tender recovery",()=>{
 it("reuses exact request after remount",()=>{
  setup();const a=reservePickupAttempt(order,100,200);
  expect(readPickupAttempt(order,100,200)).toEqual(a);
  expect(()=>reservePickupAttempt(order,100,200)).toThrow();
 });
 it("releases only first explicit pre-RPC rejection",()=>{
  setup();const a=reservePickupAttempt(order,100,200);
  expect(releaseRejectedPickupAttempt(order,a,false,rejection)).toBe(true);
  expect(readPickupAttempt(order,100,200)).toBeNull();
  expect(reservePickupAttempt(order,100,200).key).not.toBe(a.key);
 });
 it("keeps unknown earlier outcome even when a retry is rejected",()=>{
  setup();const a=reservePickupAttempt(order,100,200);
  expect(releaseRejectedPickupAttempt(order,a,false,unknown)).toBe(false);
  expect(releaseRejectedPickupAttempt(order,a,true,rejection)).toBe(false);
  expect(readPickupAttempt(order,100,200)).toEqual(a);
 });
 it("blocks changed amount or total",()=>{
  setup();reservePickupAttempt(order,100,200);
  expect(()=>readPickupAttempt(order,99,200)).toThrow();
  expect(()=>readPickupAttempt(order,100,201)).toThrow();
 });
 it("rejects clearing another work order",()=>{
  setup();const a=reservePickupAttempt(order,100,200),b=reservePickupAttempt(other,100,200);
  expect(()=>releaseRejectedPickupAttempt(other,a,false,rejection)).toThrow();
  expect(readPickupAttempt(other,100,200)).toEqual(b);
 });
 it("fails closed for malformed reservation or unavailable storage",()=>{
  const values=setup();values.set("cpipos:optical-pickup:"+order,"{}");
  expect(()=>readPickupAttempt(order,100,200)).toThrow();
  vi.stubGlobal("sessionStorage",{getItem:()=>{throw Error("disabled");}});
  expect(()=>reservePickupAttempt(order,100,200)).toThrow();
 });
});
