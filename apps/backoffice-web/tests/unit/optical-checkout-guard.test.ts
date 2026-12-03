import {describe,expect,it} from "vitest";
import {opticalSellableStock,opticalCheckoutFailure} from "../../src/lib/optical/optical-checkout-guard";
const bin=(product_id:string,on_hand:number|null,reserved:number|null,currency_code="LAK")=>({product_id,on_hand,reserved,currency_code});
describe("Optical checkout guard",()=>{
 it("blocks zero stock",()=>expect(opticalSellableStock([bin("a",0,0)],["a"]).get("a")).toBe(0));
 it("excludes reserved units",()=>expect(opticalSellableStock([bin("a",10,4)],["a"]).get("a")).toBe(6));
 it("fails closed for missing bins, unrelated products and foreign currency",()=>{
  expect([...opticalSellableStock([bin("x",20,0),bin("b",8,0,"THB")],["a","b"])]).toEqual([["a",0],["b",0]]);
 });
 it("rejects duplicate and invalid bins",()=>{
  expect([...opticalSellableStock([bin("a",10,0),bin("a",5,0),bin("b",1,2),bin("c",1.5,0),bin("d",null,0)],["a","b","c","d"])]).toEqual([["a",0],["b",0],["c",0],["d",0]]);
 });
 it("classifies service role errors",()=>expect(opticalCheckoutFailure("OPTICAL_PAYMENT_SERVICE_ROLE_REQUIRED").status).toBe(503));
 it("classifies stock errors distinctly",()=>{
  for(const e of ["OPTICAL_PAYMENT_INSUFFICIENT_AVAILABLE_STOCK","OPTICAL_PAYMENT_STOCK_NOT_RECEIVED","OPTICAL_PAYMENT_STOCK_CONCURRENT_CHANGE"])
   expect(opticalCheckoutFailure(e).code).toBe("optical_payment_stock_unavailable");
 });
 it("retains a safe unknown-outcome response",()=>{
  const r=opticalCheckoutFailure("unknown");
  expect(r.code).toBe("optical_atomic_payment_failed");
  expect(r.message).toContain("No fallback payment");
 });
});
