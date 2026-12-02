import {afterEach,describe,expect,it,vi} from "vitest";
import {webcrypto} from "node:crypto";
import {reserveOpticalDepositAttempt,completeOpticalDepositAttempt} from "../../src/lib/optical-deposit-attempt";
function setup(){
 const values=new Map<string,string>();
 vi.stubGlobal("crypto",webcrypto);
 vi.stubGlobal("sessionStorage",{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)});
 return values;
}
afterEach(()=>vi.unstubAllGlobals());
describe("Optical initial deposit tab recovery",()=>{
 it("retains exact order and tender keys on reload and refuses changed input",async()=>{
  const values=setup(),a=await reserveOpticalDepositAttempt("tenant:branch","original customer and cart");
  const b=await reserveOpticalDepositAttempt("tenant:branch","original customer and cart");
  expect(b.orderId).toBe(a.orderId);expect(b.paymentId).toBe(a.paymentId);expect(b.retry).toBe(true);
  expect(JSON.stringify([...values])).not.toContain("original customer and cart");
  await expect(reserveOpticalDepositAttempt("tenant:branch","changed amount or shift")).rejects.toThrow("OPTICAL_DEPOSIT_PENDING_RECONCILIATION");
  completeOpticalDepositAttempt("tenant:branch",a);
  expect((await reserveOpticalDepositAttempt("tenant:branch","new cart")).retry).toBe(false);
 });
});
