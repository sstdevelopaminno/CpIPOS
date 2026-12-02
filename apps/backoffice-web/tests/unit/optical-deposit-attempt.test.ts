import {afterEach,describe,expect,it,vi} from "vitest";
import {webcrypto} from "node:crypto";
import {reserveOpticalDepositAttempt,completeOpticalDepositAttempt,releaseRejectedOpticalDepositAttempt} from "../../src/lib/optical-deposit-attempt";
function setup(){
 const values=new Map<string,string>();
 vi.stubGlobal("crypto",webcrypto);
 vi.stubGlobal("sessionStorage",{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)});
 return values;
}
const rejected={ok:false,headers:new Headers({"X-Optical-Transaction-State":"not-started"})};
const unknown={ok:false,headers:new Headers()};
afterEach(()=>vi.unstubAllGlobals());
describe("Optical deposit attempt recovery",()=>{
 it("persists original IDs, refuses changed input and stores no raw signature",async()=>{
  const values=setup(),a=await reserveOpticalDepositAttempt("tenant:branch","customer and cart");
  const b=await reserveOpticalDepositAttempt("tenant:branch","customer and cart");
  expect(b.orderId).toBe(a.orderId);expect(b.paymentId).toBe(a.paymentId);expect(b.retry).toBe(true);
  expect(JSON.stringify([...values])).not.toContain("customer and cart");
  await expect(reserveOpticalDepositAttempt("tenant:branch","changed shift")).rejects.toThrow("OPTICAL_DEPOSIT_PENDING_RECONCILIATION");
  completeOpticalDepositAttempt("tenant:branch",b);
  expect((await reserveOpticalDepositAttempt("tenant:branch","new cart")).retry).toBe(false);
 });
 it("releases only an initial explicit pre-RPC rejection",async()=>{
  setup();const a=await reserveOpticalDepositAttempt("t:b","original");
  expect(releaseRejectedOpticalDepositAttempt("t:b",a,rejected)).toBe(true);
  const b=await reserveOpticalDepositAttempt("t:b","corrected");
  expect(b.retry).toBe(false);expect(b.paymentId).not.toBe(a.paymentId);
 });
 it("retains an unknown attempt even when a later retry is explicitly rejected",async()=>{
  setup();const a=await reserveOpticalDepositAttempt("t:b","original");
  expect(releaseRejectedOpticalDepositAttempt("t:b",a,unknown)).toBe(false);
  const b=await reserveOpticalDepositAttempt("t:b","original");
  expect(releaseRejectedOpticalDepositAttempt("t:b",b,rejected)).toBe(false);
  await expect(reserveOpticalDepositAttempt("t:b","corrected")).rejects.toThrow();
  expect((await reserveOpticalDepositAttempt("t:b","original")).paymentId).toBe(a.paymentId);
 });
 it("isolates branch scope and refuses to clear a different reservation",async()=>{
  setup();const a=await reserveOpticalDepositAttempt("t:b1","original");
  const b=await reserveOpticalDepositAttempt("t:b2","original");
  expect(b.paymentId).not.toBe(a.paymentId);
  expect(()=>completeOpticalDepositAttempt("t:b2",a)).toThrow();
  expect((await reserveOpticalDepositAttempt("t:b2","original")).paymentId).toBe(b.paymentId);
 });
});
