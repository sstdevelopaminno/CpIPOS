import {describe,expect,it} from "vitest";
import {opticalSellableStock,opticalCheckoutFailure,opticalUnavailableProduct,isOpticalPaymentReviewRequired,opticalPaymentOperatorMessage,opticalStockBatches,opticalMergeStockSnapshots} from "../../src/lib/optical/optical-checkout-guard";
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

describe("Optical live checkout stock snapshot",()=>{
 it("rejects a sold-out SKU before opening payment",()=>{
  expect(opticalUnavailableProduct([{product_id:"a",quantity:1}],[{id:"a",stock_on_hand_units:0}])).toBe("a");
 });
 it("aggregates duplicate option lines for one product",()=>{
  expect(opticalUnavailableProduct([{product_id:"a",quantity:1},{product_id:"a",quantity:1}],[{id:"a",stock_on_hand_units:1}])).toBe("a");
 });
 it("allows available stock exactly",()=>{
  expect(opticalUnavailableProduct([{product_id:"a",quantity:1},{product_id:"a",quantity:1}],[{id:"a",stock_on_hand_units:2}])).toBeNull();
 });
 it("rejects missing, duplicate and malformed stock",()=>{
  const items=[{product_id:"a",quantity:1}];
  for(const products of [[],[{id:"a",stock_on_hand_units:null}],[{id:"a",stock_on_hand_units:1.5}],[{id:"a",stock_on_hand_units:1},{id:"a",stock_on_hand_units:1}]])
   expect(opticalUnavailableProduct(items,products)).toBe("a");
 });
});

describe("Optical cashier recovery",()=>{
 it("classifies invalid order separately without payment fallback",()=>{
  expect(opticalCheckoutFailure("OPTICAL_PAYMENT_ORDER_INVALID").code).toBe("optical_payment_order_invalid");
 });
 it("holds only Optical rejection codes for review",()=>{
  expect(isOpticalPaymentReviewRequired("optical_atomic_payment_failed: HTTP 409")).toBe(true);
  expect(isOpticalPaymentReviewRequired("optical_payment_stock_unavailable")).toBe(true);
  expect(isOpticalPaymentReviewRequired("payment_financial_review_required")).toBe(false);
  expect(isOpticalPaymentReviewRequired(null)).toBe(false);
 });
 it("renders actionable Thai and Lao stock recovery messages",()=>{
  expect(opticalPaymentOperatorMessage("optical_payment_stock_unavailable","th")).toContain("สต๊อกไม่พอ");
  expect(opticalPaymentOperatorMessage("optical_payment_stock_unavailable","lo")).toContain("ສິນຄ້າບໍ່ພໍ");
  expect(opticalPaymentOperatorMessage("optical_payment_order_invalid","en")).toContain("Verify payment history");
 });
});

describe("Bounded Optical stock preflight",()=>{
 const ids=Array.from({length:205},(_,i)=>"00000000-0000-4000-8000-"+String(i+1).padStart(12,"0"));
 const scope={tenant_id:"tenant",branch_id:"branch"};
 it("preserves all 205 distinct product IDs in bounded requests",()=>{
   const batches=opticalStockBatches([...ids,ids[0]]);
   expect(batches.map(b=>b.length)).toEqual([100,100,5]);
   expect(batches.flat()).toEqual(ids);
 });
 it("rejects invalid IDs",()=>expect(()=>opticalStockBatches(["invalid"])).toThrow());
 it("merges complete scoped snapshots and rejects missing or duplicate rows",()=>{
   const batches=opticalStockBatches(ids),snapshots=batches.map(b=>({...scope,products:b.map(id=>({id,stock_on_hand_units:2}))}));
   expect(opticalMergeStockSnapshots(scope,batches,snapshots)).toHaveLength(205);
   expect(()=>opticalMergeStockSnapshots(scope,batches,snapshots.slice(1))).toThrow();
   expect(()=>opticalMergeStockSnapshots(scope,batches,[{...snapshots[0],branch_id:"other"},...snapshots.slice(1)])).toThrow();
   expect(()=>opticalMergeStockSnapshots(scope,batches,[{...snapshots[0],products:Array(100).fill(snapshots[0].products[0])},...snapshots.slice(1)])).toThrow();
 });
});
