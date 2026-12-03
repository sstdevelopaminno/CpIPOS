import {afterEach,describe,expect,it,vi} from "vitest";
import {webcrypto} from "node:crypto";
import {reserveOpticalDepositAttempt,completeOpticalDepositAttempt,releaseRejectedOpticalDepositAttempt,readOpticalDepositAttempt,confirmOriginalOpticalDeposit} from "../../src/lib/optical-deposit-attempt";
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
 it("reads original IDs independently of the current shift",async()=>{
  setup();const a=await reserveOpticalDepositAttempt("t:b","old shift");
  expect(readOpticalDepositAttempt("t:b")).toEqual({orderId:a.orderId,paymentId:a.paymentId,digest:a.digest});
  expect(readOpticalDepositAttempt("other:b")).toBeNull();
  await expect(reserveOpticalDepositAttempt("t:b","new shift")).rejects.toThrow();
 });
 it("accepts positive original deposit proof even after additional payment",async()=>{
  setup();const a=await reserveOpticalDepositAttempt("t:b","old shift");
  const p={work_order_id:crypto.randomUUID(),payment_id:crypto.randomUUID(),initial_amount:100,payment_method:"cash",order_total:400,paid_total:300,remaining_amount:100};
  const mock=vi.fn(async(_url:string,_init:RequestInit)=>Response.json({data:p}));
  vi.stubGlobal("fetch",mock);
  expect(await confirmOriginalOpticalDeposit(a)).toEqual(p);
  expect(JSON.parse(String(mock.mock.calls[0]?.[1].body))).toEqual({order_request_id:a.orderId,payment_request_id:a.paymentId});
  expect(readOpticalDepositAttempt("t:b")?.paymentId).toBe(a.paymentId);
  completeOpticalDepositAttempt("t:b",a);
  expect(readOpticalDepositAttempt("t:b")).toBeNull();
 });
 it("does not release a request on missing proof or inconsistent totals",async()=>{
  setup();const a=await reserveOpticalDepositAttempt("t:b","old shift");
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({error:{message:"unknown"}},{status:409})));
  await expect(confirmOriginalOpticalDeposit(a)).rejects.toThrow();
  const p={work_order_id:crypto.randomUUID(),payment_id:crypto.randomUUID(),initial_amount:100,payment_method:"cash",order_total:400,paid_total:300,remaining_amount:200};
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({data:p})));
  await expect(confirmOriginalOpticalDeposit(a)).rejects.toThrow();
  expect(readOpticalDepositAttempt("t:b")?.paymentId).toBe(a.paymentId);
 });

});
